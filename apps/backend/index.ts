import express from "express";
import { createServer } from "http";
import { PreInterviewBody, type InterviewSessionMetadata } from "./types";
import cors from "cors";
import { prisma } from "./db";
import { calculateResult } from "./result";
import { attachLiveWebSocketServer, parseInterviewMetadata } from "./live";
import { DEFAULT_COMPANY_NAME } from "./companyKnowledge";

const app = express();
app.use(express.json());
app.use(cors());
app.use(express.text({ type: ["application/sdp", "text/plain"] }));

app.post("/api/v1/pre-interview", async (req, res) => {
    const { success, data } = PreInterviewBody.safeParse(req.body ?? {});

    if (!success) {
        res.status(411).json({
            message: "Incorrect body"
        });
        return;
    }

    const metadata: InterviewSessionMetadata = {
        candidateName: data.candidateName || undefined,
        role: data.role || "Software Engineer",
        companyName: data.companyName || DEFAULT_COMPANY_NAME,
        companyInfo: data.companyInfo || undefined,
        jobDescription: data.jobDescription || undefined,
        answers: [],
    };

    const interview = await prisma.interview.create({
        data: {
            githubMetadata: JSON.stringify(metadata),
            status: "Pre",
        },
    });

    res.json({ id: interview.id });
});

app.post("/api/v1/session/user/response/:interviewId", async (req, res) => {
  const { message } = req.body;
  await prisma.message.create({
    data: {
        interviewId: req.params.interviewId!,
        type: "User",
        message: message
    }
  });

  res.json({message: "Message saved"});
})

const evaluatingInterviews = new Set<string>();

app.get("/api/v1/result/:interviewId", async (req, res) => {
  const interviewId = req.params.interviewId;
  const interview = await prisma.interview.findFirst({
    where: {
      id: interviewId
    },
    include: {
      conversations: {
        orderBy: { createdAt: "asc" }
      }
    }
  })

  if (!interview) {
    res.status(411).json({
      message: "Interview not found"
    })
    return 
  }

  const metadata = parseInterviewMetadata(interview.githubMetadata);

  res.json({
    score: interview?.score,
    feedback: interview?.feedback,
    transcript: interview?.conversations.map(c => ({
      type: c.type,
      content: c.message,
      createdAt: c.createdAt
    })),
    status: interview.status,
    candidateName: metadata.candidateName,
    role: metadata.role,
    companyName: metadata.companyName,
    hasJobDescription: Boolean(metadata.jobDescription),
    answers: metadata.answers,
  })

  if (interview.status !== "Done" && !evaluatingInterviews.has(interviewId)) {
    evaluatingInterviews.add(interviewId);
    try {
      const result = await calculateResult(interview.conversations);

      await prisma.interview.update({
        where: {
          id: interviewId
        },
        data: {
          status: "Done",
          feedback: result.feedback,
          score: result.score
        }
      });
    } catch (err) {
      console.error(`Failed to evaluate interview ${interviewId}:`, err);
    } finally {
      evaluatingInterviews.delete(interviewId);
    }
  }
})

const PORT = Number(process.env.PORT ?? 3001);
const server = createServer(app);
attachLiveWebSocketServer(server);
server.listen(PORT, () => {
  console.log(`Backend listening on http://localhost:${PORT} (WS /ws/interview)`);
});
