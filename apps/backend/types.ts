import z from "zod";

export const PreInterviewBody = z.object({
  candidateName: z.string().trim().max(100).optional(),
  role: z.string().trim().max(100).optional(),
  companyName: z.string().trim().max(100).optional(),
  companyInfo: z.string().trim().max(8000).optional(),
  jobDescription: z.string().trim().max(12000).optional(),
});

export interface RecordedAnswer {
  stage: number;
  question: string;
  answer: string;
  recordedAt: string;
}

export interface InterviewSessionMetadata {
  candidateName?: string;
  role: string;
  companyName: string;
  companyInfo?: string;
  jobDescription?: string;
  answers: RecordedAnswer[];
}
