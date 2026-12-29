import { BACKEND_URL } from "@/lib/config";
import axios from "axios";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Bot, ClipboardCheck, Loader2, Sparkles, User } from "lucide-react";
import { Button } from "./ui/button";
import { cn } from "@/lib/utils";

interface RecordedAnswer {
    stage: number;
    question: string;
    answer: string;
    recordedAt: string;
}

interface ResultData {
    transcript: { type: "Assistant" | "User"; content: string; createdAt: string }[];
    score: number;
    feedback: string;
    status: "Done" | "InProgress" | "Pre";
    candidateName?: string;
    role?: string;
    companyName?: string;
    answers?: RecordedAnswer[];
}

const STAGE_NAMES: Record<number, string> = {
    1: "Introduction",
    2: "Technical Background",
    3: "Significant Challenge",
};

const CONTROL_TOKEN_REGEX =
    /<(?:ctrl\d+|noise|silence|music|laughter|cough|inaudible|applause|unk|breath|sigh)>/gi;

function cleanMessage(raw: string): string {
    return raw.replace(CONTROL_TOKEN_REGEX, " ").replace(/\s+/g, " ").trim();
}

export function Result() {
    const { interviewId } = useParams();
    const navigate = useNavigate();
    const [result, setResult] = useState<ResultData>({
        score: 0,
        feedback: "",
        transcript: [],
        status: "Pre",
        answers: [],
    });

    useEffect(() => {
        const fetchResult = () =>
            axios.get(`${BACKEND_URL}/api/v1/result/${interviewId}`).then((response) => {
                setResult(response.data);
                return response.data.status as ResultData["status"];
            });

        fetchResult();
        const intervalId = setInterval(async () => {
            const s = await fetchResult();
            if (s === "Done") clearInterval(intervalId);
        }, 5000);

        return () => clearInterval(intervalId);
    }, [interviewId]);

    const ready = result.status === "Done";
    const answers = result.answers ?? [];
    const cleanedTranscript = result.transcript
        .map((m) => ({ ...m, content: cleanMessage(m.content) }))
        .filter((m) => m.content.length > 0);

    return (
        <main className="mx-auto min-h-screen w-full max-w-3xl px-6 py-12">
            <header className="mb-10 flex items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight">Interview results</h1>
                    <p className="mt-1 text-sm text-muted-foreground">
                        {result.candidateName ? `${result.candidateName} · ` : ""}
                        {result.role || "Software Engineer"}
                        {result.companyName ? ` at ${result.companyName}` : ""}
                    </p>
                </div>
                <Button variant="outline" onClick={() => navigate("/")}>
                    New interview
                </Button>
            </header>

            {!ready ? (
                <div className="flex flex-col items-center justify-center gap-4 rounded-xl border border-border bg-card/50 py-24 text-center">
                    <Loader2 className="size-7 animate-spin text-muted-foreground" />
                    <div>
                        <p className="font-medium">Analyzing your interview…</p>
                        <p className="mt-1 text-sm text-muted-foreground">
                            This usually takes a few seconds.
                        </p>
                    </div>
                </div>
            ) : (
                <div className="flex flex-col gap-8">
                    {/* Score + feedback */}
                    <section className="rounded-xl border border-border bg-card/60 p-6 backdrop-blur">
                        <div className="flex items-start justify-between gap-6">
                            <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                                <Sparkles className="size-4 text-violet-400" />
                                AI Feedback
                            </div>
                            <div className="flex shrink-0 items-baseline gap-1">
                                <span className="text-3xl font-bold tracking-tight">
                                    {result.score}
                                </span>
                                <span className="text-sm text-muted-foreground">/ 10</span>
                            </div>
                        </div>
                        <p className="mt-4 whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
                            {result.feedback}
                        </p>
                    </section>

                    {/* Structured recorded answers */}
                    {answers.length > 0 && (
                        <section>
                            <h2 className="mb-4 flex items-center gap-2 text-sm font-medium text-muted-foreground">
                                <ClipboardCheck className="size-4 text-emerald-400" />
                                Recorded Answers
                            </h2>
                            <div className="flex flex-col gap-3">
                                {answers.map((item) => (
                                    <div
                                        key={`${item.stage}-${item.recordedAt}`}
                                        className="rounded-xl border border-border bg-card/50 p-4"
                                    >
                                        <span className="inline-block rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-400">
                                            Stage {item.stage} · {STAGE_NAMES[item.stage] || "Answer"}
                                        </span>
                                        <p className="mt-2 text-xs font-medium text-muted-foreground">
                                            {item.question}
                                        </p>
                                        <p className="mt-1.5 text-sm leading-relaxed text-foreground/90">
                                            {item.answer}
                                        </p>
                                    </div>
                                ))}
                            </div>
                        </section>
                    )}

                    {/* Transcript */}
                    <section>
                        <h2 className="mb-4 text-sm font-medium text-muted-foreground">
                            Conversation
                        </h2>
                        <div className="flex flex-col gap-4">
                            {cleanedTranscript.length === 0 && (
                                <p className="text-sm text-muted-foreground">
                                    No messages were recorded for this interview.
                                </p>
                            )}
                            {cleanedTranscript.map((m, i) => {
                                const isAi = m.type === "Assistant";
                                return (
                                    <div
                                        key={i}
                                        className={cn(
                                            "flex gap-3",
                                            isAi ? "justify-start" : "flex-row-reverse",
                                        )}
                                    >
                                        <div
                                            className={cn(
                                                "grid size-8 shrink-0 place-items-center rounded-full text-white",
                                                isAi
                                                    ? "bg-gradient-to-br from-violet-400 to-indigo-600"
                                                    : "bg-gradient-to-br from-emerald-300 to-teal-600",
                                            )}
                                        >
                                            {isAi ? (
                                                <Bot className="size-4" />
                                            ) : (
                                                <User className="size-4" />
                                            )}
                                        </div>
                                        <div
                                            className={cn(
                                                "max-w-[80%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed",
                                                isAi
                                                    ? "rounded-tl-sm bg-card text-foreground"
                                                    : "rounded-tr-sm bg-primary text-primary-foreground",
                                            )}
                                        >
                                            {m.content}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </section>
                </div>
            )}
        </main>
    );
}
