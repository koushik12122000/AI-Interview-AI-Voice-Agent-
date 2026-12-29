import { z } from "zod";
import { GoogleGenAI } from "@google/genai";

const outputSchema = z.object({
  feedback: z.string().describe("Feedback for the user"),
  score: z.int().min(0).max(10).describe("Score out of 10 for their interview"),
});

const RESULT_MODELS = [
  process.env.GEMINI_RESULT_MODEL,
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
].filter((m): m is string => Boolean(m));

const RESULT_PROMPT = `
You are an expert technical interviewer evaluator. Evaluate the candidate's interview transcript.
Give them an integer score from 0 to 10 and clear, constructive feedback covering strengths and areas to improve.

Return ONLY valid JSON matching:
{
  "feedback": string,
  "score": integer
}

Transcript:
{{USER_TRANSCRIPT}}
`;

export async function calculateResult(
  messages: {
    type: "Assistant" | "User";
    message: string;
    createdAt: Date;
  }[],
) {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
  const contents = RESULT_PROMPT.replace(
    "{{USER_TRANSCRIPT}}",
    JSON.stringify(messages),
  );
  const jsonSchema = z.toJSONSchema(outputSchema);

  let lastError: unknown;
  for (const model of RESULT_MODELS) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          responseMimeType: "application/json",
          responseJsonSchema: jsonSchema,
        },
      });
      const text = response.text?.trim();
      if (!text) continue;
      const result = outputSchema.parse(JSON.parse(text));
      return result;
    } catch (err) {
      lastError = err;
      console.warn(`Result evaluation failed with model ${model}, trying next...`);
    }
  }

  throw lastError ?? new Error("All Gemini models failed to evaluate result");
}
