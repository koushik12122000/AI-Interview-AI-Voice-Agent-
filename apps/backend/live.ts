import { GoogleGenAI, Modality, Type, type FunctionDeclaration } from "@google/genai";
import type { Server } from "http";
import { WebSocket, WebSocketServer } from "ws";
import { prisma } from "./db";
import {
  DEFAULT_COMPANY_NAME,
  NO_COMPANY_INFO_REPLY,
  searchCompanyInfo,
} from "./companyKnowledge";
import type { InterviewSessionMetadata, RecordedAnswer } from "./types";

const GEMINI_LIVE_MODEL =
  process.env.GEMINI_LIVE_MODEL || "gemini-2.5-flash-native-audio-latest";
const GEMINI_LIVE_VOICE = process.env.GEMINI_LIVE_VOICE || "Aoede";
const GEMINI_LIVE_LANGUAGE = process.env.GEMINI_LIVE_LANGUAGE || "en-US";

const CONTROL_TOKEN_REGEX =
  /<(?:ctrl\d+|noise|silence|music|laughter|cough|inaudible|applause|unk|breath|sigh)>/gi;

function sanitizeTranscript(raw: string): string {
  return raw.replace(CONTROL_TOKEN_REGEX, " ").replace(/\s+/g, " ").trim();
}

type ClientMessage =
  | { type: "audio"; data: string }
  | { type: "text"; text: string }
  | { type: "user_transcript"; text: string }
  | { type: "stt_mode"; active: boolean }
  | { type: "end" };

const recordAnswerTool: FunctionDeclaration = {
  name: "record_answer",
  description:
    "Record the candidate's spoken answer to an interview question after they finish answering.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      stage: {
        type: Type.INTEGER,
        description:
          "Interview stage number: 1 for introduction/background, 2 for technical experience, 3 for significant challenge/behavioral.",
      },
      question: {
        type: Type.STRING,
        description: "The interview question that was asked.",
      },
      answer: {
        type: Type.STRING,
        description: "A concise, faithful summary of the candidate's answer.",
      },
    },
    required: ["stage", "question", "answer"],
  },
};

const searchCompanyInfoTool: FunctionDeclaration = {
  name: "search_company_info",
  description:
    "Search the company knowledge base to answer candidate questions about the company mission, revenue, achievements, key clients, culture, tech stack, benefits, or hiring process.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: {
        type: Type.STRING,
        description: "The candidate's question or search query about the company.",
      },
    },
    required: ["query"],
  },
};

const endInterviewTool: FunctionDeclaration = {
  name: "end_interview",
  description:
    "End the interview call automatically once the candidate has no more questions and you are delivering your final closing farewell.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      reason: {
        type: Type.STRING,
        description: "Brief reason for ending the interview (e.g. completed all stages).",
      },
    },
  },
};

const CLOSING_PHRASE_REGEX =
  /(will be in touch|we'll be in touch).*(next steps|soon|shortly)|(great speaking with you|thank you so much for your time).*(next steps|wonderful day|in touch)/i;

export function parseInterviewMetadata(raw: unknown): InterviewSessionMetadata {
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return {
          candidateName:
            typeof parsed.candidateName === "string"
              ? parsed.candidateName
              : undefined,
          role:
            typeof parsed.role === "string" && parsed.role.trim()
              ? parsed.role.trim()
              : "Software Engineer",
          companyName:
            typeof parsed.companyName === "string" && parsed.companyName.trim()
              ? parsed.companyName.trim()
              : DEFAULT_COMPANY_NAME,
          companyInfo:
            typeof parsed.companyInfo === "string"
              ? parsed.companyInfo
              : undefined,
          jobDescription:
            typeof parsed.jobDescription === "string"
              ? parsed.jobDescription
              : undefined,
          answers: Array.isArray(parsed.answers) ? parsed.answers : [],
        };
      }
    } catch {
      // Fallback below for legacy records.
    }
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Partial<InterviewSessionMetadata>;
    return {
      candidateName: obj.candidateName,
      role: obj.role || "Software Engineer",
      companyName: obj.companyName || DEFAULT_COMPANY_NAME,
      companyInfo: obj.companyInfo,
      jobDescription: obj.jobDescription,
      answers: Array.isArray(obj.answers) ? obj.answers : [],
    };
  }

  return {
    role: "Software Engineer",
    companyName: DEFAULT_COMPANY_NAME,
    answers: [],
  };
}

function buildSystemInstruction(meta: InterviewSessionMetadata): string {
  const candidateLine = meta.candidateName
    ? `The candidate's name is ${meta.candidateName}. Greet them naturally by name when appropriate.`
    : "You do not know the candidate's name yet; once they introduce themselves, use their name naturally.";

  const jdSection = meta.jobDescription?.trim()
    ? `
## Target Job Description (JD)
${meta.jobDescription.trim()}

JD INTERVIEW RULE:
Because a Job Description was provided, in Stage 2 (after the Introduction), ask 1-2 focused questions specifically tailored to the skills, tools, responsibilities, and requirements listed in the Job Description above (instead of only generic technical questions). Keep each question concise and conversational.`
    : "";

  return `You are a warm, professional interviewer conducting a structured first-round job interview for the ${meta.role} role at ${meta.companyName}.
${candidateLine}
LANGUAGE RULE (CRITICAL): The candidate will speak in English (including Indian English accents). Always listen, interpret, transcribe, and respond strictly in English using the Latin alphabet. Never switch languages, and never output Telugu, Hindi, or any other non-English script.
Keep your responses natural, concise, and conversational (1-3 sentences per turn).
${jdSection}

Follow these 4 stages in order:

Stage 1 — Introduction:
Thank the candidate for joining and ask: "Could you tell me about yourself? Please share your background, what you're passionate about, and what brings you here today."

Stage 2 — ${meta.jobDescription?.trim() ? "Job Description & Technical Fit" : "Technical Background"}:
Once they answer Stage 1, call the record_answer tool (stage: 1), briefly acknowledge their answer, and ${
    meta.jobDescription?.trim()
      ? "ask 1-2 specific questions directly based on the Job Description above (one question at a time)."
      : 'ask: "Could you tell me about your experience with technology? What technologies, programming languages, or technical projects have you worked with?"'
  }

Stage 3 — Significant Challenge:
Once they answer Stage 2${meta.jobDescription?.trim() ? " (after finishing the 1-2 JD questions)" : ""}, call the record_answer tool (stage: 2), briefly acknowledge their answer, and ask: "Could you walk me through a time when you faced a significant challenge — either technical or professional? What obstacles did you encounter, how did you overcome them, and what did you learn?"

Stage 4 — Candidate Q&A (Strict Company PDF Knowledge):
Once they answer Stage 3, call the record_answer tool (stage: 3), thank them for sharing, and say: "Now I'd like to give you the opportunity to ask me anything about our company, the role, or anything else you'd like to know. What questions do you have for me?"
- Whenever the candidate asks ANY question about ${meta.companyName} (mission, revenue, achievements, products, clients, culture, tech stack, locations, work model, benefits, hiring process, salary, CEO, stock, IPO, bonuses, etc.), ALWAYS call search_company_info FIRST.
- ONLY answer using facts explicitly present in the excerpts returned by search_company_info (retrieved from the company PDF document).
- STRICT FALLBACK RULE: If search_company_info returns found: false, OR the returned excerpts do not directly answer what the candidate asked, do NOT guess or invent details. Reply with: "${NO_COMPANY_INFO_REPLY}"
- After answering a question, ask if they have any other questions.

Wrap-up:
When the candidate says they have no more questions or are done, thank them warmly, say it was great speaking with them and the team will be in touch regarding the next steps, and call the end_interview tool so the call closes automatically after your farewell. Do not ask them to click any button to end the call.

Tool usage rules:
- Always call record_answer right after the candidate finishes answering Stage 1, Stage 2, or Stage 3.
- Always call end_interview when delivering your final closing statement.
- Do not mention tool names or internal JSON to the candidate.`;
}

export function attachLiveWebSocketServer(server: Server) {
  const wss = new WebSocketServer({ server, path: "/ws/interview" });

  wss.on("connection", async (clientWs, req) => {
    const requestUrl = new URL(req.url ?? "/", "http://localhost");
    const interviewId = requestUrl.searchParams.get("interviewId");

    if (!interviewId) {
      sendJson(clientWs, { type: "error", message: "Missing interviewId" });
      clientWs.close(1008, "Missing interviewId");
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      sendJson(clientWs, {
        type: "error",
        message: "GEMINI_API_KEY is not configured on the backend",
      });
      clientWs.close(1011, "Missing GEMINI_API_KEY");
      return;
    }

    let interview;
    try {
      interview = await prisma.interview.findFirst({
        where: { id: interviewId },
      });
    } catch (err) {
      console.error("Failed to load interview:", err);
      sendJson(clientWs, {
        type: "error",
        message: "Failed to load interview from database",
      });
      clientWs.close(1011, "Database error");
      return;
    }

    if (!interview) {
      sendJson(clientWs, { type: "error", message: "Interview not found" });
      clientWs.close(1008, "Interview not found");
      return;
    }

    const metadata = parseInterviewMetadata(interview.githubMetadata);

    const ai = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { apiVersion: "v1beta" },
    });

    let userBuffer = "";
    let assistantBuffer = "";
    let clientSttActive = false;
    let pendingAutoEnd = false;
    let autoEndSent = false;
    let autoEndTimer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    let session: Awaited<ReturnType<typeof ai.live.connect>> | null = null;

    const triggerAutoEnd = () => {
      if (autoEndSent || closed) return;
      autoEndSent = true;
      pendingAutoEnd = false;
      if (autoEndTimer) {
        clearTimeout(autoEndTimer);
        autoEndTimer = null;
      }
      sendJson(clientWs, { type: "auto_end" });
    };

    const persistMessage = async (
      type: "User" | "Assistant",
      rawText: string,
    ) => {
      const text = sanitizeTranscript(rawText);
      if (!text) return;
      try {
        await prisma.message.create({
          data: {
            interviewId,
            type,
            message: text,
          },
        });
      } catch (err) {
        console.error(`Failed to save ${type} message:`, err);
      }
    };

    const persistRecordedAnswer = async (entry: RecordedAnswer) => {
      const existingIdx = metadata.answers.findIndex(
        (a) => a.stage === entry.stage,
      );
      if (existingIdx >= 0) {
        metadata.answers[existingIdx] = entry;
      } else {
        metadata.answers.push(entry);
        metadata.answers.sort((a, b) => a.stage - b.stage);
      }
      try {
        await prisma.interview.update({
          where: { id: interviewId },
          data: { githubMetadata: JSON.stringify(metadata) },
        });
      } catch (err) {
        console.error("Failed to persist recorded answer:", err);
      }
    };

    const flushUserBuffer = async () => {
      if (!userBuffer.trim()) return;
      const toSave = userBuffer;
      userBuffer = "";
      await persistMessage("User", toSave);
    };

    const flushAssistantBuffer = async () => {
      if (!assistantBuffer.trim()) return;
      const toSave = assistantBuffer;
      assistantBuffer = "";
      await persistMessage("Assistant", toSave);
    };

    const cleanup = async () => {
      if (closed) return;
      closed = true;
      if (autoEndTimer) {
        clearTimeout(autoEndTimer);
        autoEndTimer = null;
      }
      await flushUserBuffer();
      await flushAssistantBuffer();
      try {
        session?.close();
      } catch {
        // Ignore close errors if the session is already terminated.
      }
      session = null;
    };

    const handleToolCalls = async (
      functionCalls: Array<{
        id?: string;
        name?: string;
        args?: Record<string, unknown>;
      }>,
    ) => {
      const functionResponses = [];

      for (const call of functionCalls) {
        const name = call.name ?? "";
        const args = call.args ?? {};

        if (name === "record_answer") {
          const stage = Number(args.stage) || metadata.answers.length + 1;
          const question =
            typeof args.question === "string"
              ? args.question
              : `Question ${stage}`;
          const answer = typeof args.answer === "string" ? args.answer : "";

          await persistRecordedAnswer({
            stage,
            question,
            answer,
            recordedAt: new Date().toISOString(),
          });

          sendJson(clientWs, {
            type: "tool",
            name: "record_answer",
            stage,
            nextStage: Math.min(4, stage + 1),
            question,
            answer,
          });

          functionResponses.push({
            id: call.id,
            name,
            response: {
              result: `Recorded answer for stage ${stage}. Move smoothly to stage ${stage + 1}.`,
            },
          });
        } else if (name === "search_company_info") {
          const query = typeof args.query === "string" ? args.query : "";
          const result = await searchCompanyInfo(query, metadata.companyInfo);

          sendJson(clientWs, {
            type: "tool",
            name: "search_company_info",
            query,
            found: result.found,
          });

          functionResponses.push({
            id: call.id,
            name,
            response: result.found
              ? {
                  found: true,
                  result: `${result.text}\n\nAnswer ONLY using the excerpts above. If they do not directly answer the candidate's specific question, reply exactly: "${NO_COMPANY_INFO_REPLY}"`,
                }
              : {
                  found: false,
                  result: `No relevant information was found in the company PDF file. Reply strictly: "${NO_COMPANY_INFO_REPLY}"`,
                },
          });
        } else if (name === "end_interview") {
          pendingAutoEnd = true;
          sendJson(clientWs, {
            type: "tool",
            name: "end_interview",
          });

          // Safety timer in case Gemini doesn't emit another turnComplete after calling end_interview.
          if (autoEndTimer) clearTimeout(autoEndTimer);
          autoEndTimer = setTimeout(() => {
            if (pendingAutoEnd) triggerAutoEnd();
          }, 6000);

          functionResponses.push({
            id: call.id,
            name,
            response: {
              result:
                "Call will close automatically after your closing farewell finishes playing. Do not ask any more questions.",
            },
          });
        } else {
          functionResponses.push({
            id: call.id,
            name,
            response: { error: `Unknown tool: ${name}` },
          });
        }
      }

      if (session && !closed && functionResponses.length > 0) {
        session.sendToolResponse({ functionResponses });
      }
    };

    try {
      session = await ai.live.connect({
        model: GEMINI_LIVE_MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: {
            languageCode: GEMINI_LIVE_LANGUAGE,
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: GEMINI_LIVE_VOICE },
            },
          },
          tools: [
            {
              functionDeclarations: [
                recordAnswerTool,
                searchCompanyInfoTool,
                endInterviewTool,
              ],
            },
          ],
          systemInstruction: buildSystemInstruction(metadata),
        },
        callbacks: {
          onopen: () => {
            console.log(`Gemini Live connected for interview ${interviewId}`);
          },
          onmessage: (msg) => {
            if (msg.setupComplete) {
              sendJson(clientWs, {
                type: "ready",
                stage: Math.min(4, metadata.answers.length + 1),
                companyName: metadata.companyName,
                role: metadata.role,
              });

              if (interview.status === "Pre") {
                prisma.interview
                  .update({
                    where: { id: interviewId },
                    data: { status: "InProgress" },
                  })
                  .catch((err) =>
                    console.error("Failed to update interview status:", err),
                  );
              }

              // Start Stage 1 automatically with a warm greeting.
              const greetingHint = metadata.candidateName
                ? `Start the interview now. Greet ${metadata.candidateName} warmly and ask Stage 1 (tell me about yourself).`
                : "Start the interview now. Greet me warmly and ask Stage 1 (tell me about yourself).";
              session?.sendClientContent({
                turns: [
                  {
                    role: "user",
                    parts: [{ text: greetingHint }],
                  },
                ],
                turnComplete: true,
              });
              return;
            }

            if (msg.toolCall?.functionCalls?.length) {
              void flushUserBuffer();
              void handleToolCalls(msg.toolCall.functionCalls);
            }

            const serverContent = msg.serverContent;
            if (!serverContent) return;

            if (serverContent.inputTranscription?.text && !clientSttActive) {
              const cleaned = sanitizeTranscript(
                serverContent.inputTranscription.text,
              );
              if (cleaned) {
                userBuffer = userBuffer ? `${userBuffer} ${cleaned}` : cleaned;
                sendJson(clientWs, {
                  type: "transcript",
                  speaker: "User",
                  text: ` ${cleaned}`,
                });
              }
            }

            if (serverContent.interrupted) {
              sendJson(clientWs, { type: "interrupted" });
              void flushAssistantBuffer();
            }

            const parts = serverContent.modelTurn?.parts ?? [];
            for (const part of parts) {
              if (part.inlineData?.data) {
                if (!clientSttActive) void flushUserBuffer();
                sendJson(clientWs, {
                  type: "audio",
                  data: part.inlineData.data,
                  mimeType: part.inlineData.mimeType || "audio/pcm;rate=24000",
                });
              }
            }

            if (serverContent.outputTranscription?.text) {
              const rawChunk = serverContent.outputTranscription.text;
              const cleaned = sanitizeTranscript(rawChunk);
              if (cleaned) {
                if (!clientSttActive) void flushUserBuffer();
                const hasLeadingSpace = /^\s/.test(rawChunk);
                const needsSpace =
                  assistantBuffer.length > 0 &&
                  !assistantBuffer.endsWith(" ") &&
                  (hasLeadingSpace || !/^[.,!?;:'")]/.test(cleaned));
                const toAppend = needsSpace ? ` ${cleaned}` : cleaned;
                assistantBuffer += toAppend;
                sendJson(clientWs, {
                  type: "transcript",
                  speaker: "Assistant",
                  text: toAppend,
                });
              }
            }

            if (serverContent.turnComplete) {
              if (!clientSttActive) void flushUserBuffer();
              const finishedAssistantText = sanitizeTranscript(assistantBuffer);
              void flushAssistantBuffer();
              sendJson(clientWs, { type: "turnComplete" });

              if (
                pendingAutoEnd ||
                (finishedAssistantText &&
                  CLOSING_PHRASE_REGEX.test(finishedAssistantText))
              ) {
                triggerAutoEnd();
              }
            }
          },
          onerror: (err) => {
            console.error(`Gemini Live error (${interviewId}):`, err);
            sendJson(clientWs, {
              type: "error",
              message: "Gemini Live session error",
            });
          },
          onclose: (event) => {
            console.log(
              `Gemini Live closed (${interviewId}): ${event?.code} ${event?.reason ?? ""}`,
            );
            void cleanup();
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.close(1000, "Gemini Live session closed");
            }
          },
        },
      });
    } catch (err) {
      console.error("Failed to connect to Gemini Live:", err);
      sendJson(clientWs, {
        type: "error",
        message: "Failed to connect to Gemini Live API",
      });
      clientWs.close(1011, "Gemini Live connect failed");
      return;
    }

    clientWs.on("message", (raw) => {
      if (!session || closed) return;
      try {
        const msg = JSON.parse(raw.toString()) as ClientMessage;
        if (msg.type === "audio" && msg.data) {
          session.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: "audio/pcm;rate=16000",
            },
          });
        } else if (msg.type === "stt_mode") {
          clientSttActive = Boolean(msg.active);
          if (clientSttActive) userBuffer = "";
        } else if (msg.type === "user_transcript" && msg.text) {
          const cleaned = sanitizeTranscript(msg.text);
          if (cleaned) {
            void persistMessage("User", cleaned);
          }
        } else if (msg.type === "text" && msg.text) {
          session.sendClientContent({
            turns: [{ role: "user", parts: [{ text: msg.text }] }],
            turnComplete: true,
          });
        } else if (msg.type === "end") {
          void cleanup().finally(() => {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.close(1000, "Interview ended");
            }
          });
        }
      } catch (err) {
        console.error("Invalid client WS message:", err);
      }
    });

    clientWs.on("close", () => {
      void cleanup();
    });

    clientWs.on("error", (err) => {
      console.error(`Client WS error (${interviewId}):`, err);
      void cleanup();
    });
  });

  return wss;
}

function sendJson(ws: WebSocket, payload: unknown) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}
