import { useState } from "react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { toast } from "sonner";
import axios from "axios";
import { BACKEND_URL } from "@/lib/config";
import { useNavigate } from "react-router";
import {
    ArrowRight,
    Briefcase,
    Building2,
    ChevronDown,
    ChevronUp,
    FileText,
    Loader2,
    Mic,
    User,
} from "lucide-react";

const STAGES = [
    "1. Introduction",
    "2. Technical / JD fit",
    "3. Challenge",
    "4. Company Q&A",
];

export function Form() {
    const [candidateName, setCandidateName] = useState("");
    const [role, setRole] = useState("");
    const [showCompanyConfig, setShowCompanyConfig] = useState(false);
    const [companyName, setCompanyName] = useState("");
    const [companyInfo, setCompanyInfo] = useState("");
    const [jobDescription, setJobDescription] = useState("");
    const [loading, setLoading] = useState(false);
    const navigate = useNavigate();

    async function onSubmit() {
        setLoading(true);
        try {
            const response = await axios.post(`${BACKEND_URL}/api/v1/pre-interview`, {
                candidateName: candidateName.trim() || undefined,
                role: role.trim() || undefined,
                companyName: companyName.trim() || undefined,
                companyInfo: companyInfo.trim() || undefined,
                jobDescription: jobDescription.trim() || undefined,
            });
            navigate(`/interview/${response.data.id}`);
        } catch {
            toast("Something went wrong starting your interview. Please try again.");
            setLoading(false);
        }
    }

    return (
        <main className="flex min-h-screen w-screen items-center justify-center px-6 py-12">
            <div className="flex w-full max-w-xl flex-col items-center text-center">
                <span className="mb-6 inline-flex items-center gap-2 rounded-full border border-border bg-card/50 px-3 py-1 text-xs font-medium text-muted-foreground backdrop-blur">
                    <Mic className="size-3.5 text-primary" />
                    Structured AI voice interview
                </span>

                <h1 className="bg-gradient-to-b from-foreground to-foreground/60 bg-clip-text text-4xl font-bold tracking-tight text-transparent sm:text-5xl">
                    AI Interviewer
                </h1>
                <p className="mt-4 max-w-md text-balance text-base text-muted-foreground">
                    Start a realistic, voice-driven job interview right away. We'll walk through
                    your introduction, technical or JD-based questions, a past challenge, and answer
                    your questions from the company guide.
                </p>

                {/* Stage preview pills */}
                <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
                    {STAGES.map((stage) => (
                        <span
                            key={stage}
                            className="rounded-full border border-border/70 bg-card/40 px-2.5 py-1 text-xs text-muted-foreground"
                        >
                            {stage}
                        </span>
                    ))}
                </div>

                {/* Form card */}
                <div className="mt-8 w-full rounded-2xl border border-border bg-card/60 p-5 text-left shadow-sm backdrop-blur">
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                            Your name (optional)
                            <div className="relative flex items-center">
                                <User className="pointer-events-none absolute left-3 size-4 text-muted-foreground" />
                                <Input
                                    value={candidateName}
                                    placeholder="e.g. James"
                                    onChange={(e) => setCandidateName(e.target.value)}
                                    onKeyDown={(e) => e.key === "Enter" && !loading && onSubmit()}
                                    disabled={loading}
                                    className="bg-background/60 pl-9"
                                />
                            </div>
                        </label>

                        <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                            Target role (optional)
                            <div className="relative flex items-center">
                                <Briefcase className="pointer-events-none absolute left-3 size-4 text-muted-foreground" />
                                <Input
                                    value={role}
                                    placeholder="Software Engineer"
                                    onChange={(e) => setRole(e.target.value)}
                                    onKeyDown={(e) => e.key === "Enter" && !loading && onSubmit()}
                                    disabled={loading}
                                    className="bg-background/60 pl-9"
                                />
                            </div>
                        </label>
                    </div>

                    {/* Optional company RAG knowledge base */}
                    <button
                        type="button"
                        onClick={() => setShowCompanyConfig((v) => !v)}
                        className="mt-4 flex w-full items-center justify-between rounded-lg px-1 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                    >
                        <span className="inline-flex items-center gap-1.5">
                            <Building2 className="size-3.5" />
                            Customize company info for Q&A (optional)
                        </span>
                        {showCompanyConfig ? (
                            <ChevronUp className="size-4" />
                        ) : (
                            <ChevronDown className="size-4" />
                        )}
                    </button>

                    {showCompanyConfig && (
                        <div className="mt-3 flex flex-col gap-3 border-t border-border/60 pt-3">
                            <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                                Company name
                                <Input
                                    value={companyName}
                                    placeholder="Tech Company, Inc."
                                    onChange={(e) => setCompanyName(e.target.value)}
                                    disabled={loading}
                                    className="bg-background/60"
                                />
                            </label>
                            <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                                Company facts / FAQ (used during Stage 4 Q&A)
                                <textarea
                                    value={companyInfo}
                                    onChange={(e) => setCompanyInfo(e.target.value)}
                                    disabled={loading}
                                    rows={4}
                                    placeholder="Leave blank to retrieve answers from the built-in company_info.pdf guide (mission, revenue, achievements, clients, stack, locations, and benefits)."
                                    className="w-full resize-y rounded-lg border border-border bg-background/60 px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus:border-ring focus:outline-none focus:ring-[2px] focus:ring-ring/30"
                                />
                            </label>
                        </div>
                    )}

                    {/* Optional Job Description (JD) section */}
                    <div className="mt-4 border-t border-border/60 pt-4">
                        <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                            <span className="inline-flex items-center gap-1.5">
                                <FileText className="size-3.5" />
                                Job Description / JD (optional)
                            </span>
                            <textarea
                                value={jobDescription}
                                onChange={(e) => setJobDescription(e.target.value)}
                                disabled={loading}
                                rows={4}
                                placeholder="Paste a Job Description here to get 1-2 tailored questions on those requirements. Leave blank to use the standard interview questions."
                                className="w-full resize-y rounded-lg border border-border bg-background/60 px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus:border-ring focus:outline-none focus:ring-[2px] focus:ring-ring/30"
                            />
                        </label>
                    </div>

                    <Button
                        disabled={loading}
                        onClick={onSubmit}
                        size="lg"
                        className="mt-5 w-full gap-2"
                    >
                        {loading ? (
                            <>
                                <Loader2 className="size-4 animate-spin" />
                                Starting interview…
                            </>
                        ) : (
                            <>
                                Start interview
                                <ArrowRight className="size-4" />
                            </>
                        )}
                    </Button>
                </div>

                <p className="mt-3 text-xs text-muted-foreground">
                    We'll ask for microphone access once your interview begins. Your answers are
                    automatically recorded and evaluated at the end.
                </p>
            </div>
        </main>
    );
}
