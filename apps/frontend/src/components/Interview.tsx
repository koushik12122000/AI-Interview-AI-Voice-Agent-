import { WS_BACKEND_URL } from "@/lib/config";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { AlertCircle, Bot, CheckCircle2, Loader2, PhoneOff, Search, User } from "lucide-react";
import { Button } from "./ui/button";
import { VoiceOrb } from "./VoiceOrb";
import { cn } from "@/lib/utils";

type Status = "connecting" | "live" | "ending" | "error";

const STAGE_LABELS = ["Intro", "Technical", "Challenge", "Company Q&A"];

const TARGET_INPUT_SAMPLE_RATE = 16000;
const OUTPUT_SAMPLE_RATE = 24000;
const MIC_NOISE_GATE_RMS = 0.008;

const CONTROL_TOKEN_REGEX =
    /<(?:ctrl\d+|noise|silence|music|laughter|cough|inaudible|applause|unk|breath|sigh)>/gi;

function sanitizeTranscript(raw: string): string {
    return raw.replace(CONTROL_TOKEN_REGEX, " ").replace(/\s+/g, " ").trim();
}

interface SpeechRecognitionAlternativeLike {
    transcript: string;
}

interface SpeechRecognitionResultLike {
    isFinal: boolean;
    [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionEventLike {
    resultIndex: number;
    results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
    continuous: boolean;
    interimResults: boolean;
    lang: string;
    onresult: ((event: SpeechRecognitionEventLike) => void) | null;
    onerror: ((event: { error: string }) => void) | null;
    onend: (() => void) | null;
    start(): void;
    stop(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function downsampleToInt16(
    input: Float32Array,
    inputSampleRate: number,
    targetSampleRate: number,
): Int16Array {
    if (inputSampleRate === targetSampleRate) {
        const result = new Int16Array(input.length);
        for (let i = 0; i < input.length; i++) {
            const s = Math.max(-1, Math.min(1, input[i]!));
            result[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }
        return result;
    }

    const ratio = inputSampleRate / targetSampleRate;
    const newLength = Math.round(input.length / ratio);
    const result = new Int16Array(newLength);

    for (let i = 0; i < newLength; i++) {
        const start = Math.round(i * ratio);
        const end = Math.min(input.length, Math.round((i + 1) * ratio));
        let sum = 0;
        let count = 0;
        for (let j = start; j < end; j++) {
            sum += input[j]!;
            count++;
        }
        const sample = count > 0 ? sum / count : 0;
        const clamped = Math.max(-1, Math.min(1, sample));
        result[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    }
    return result;
}

function int16ToBase64(pcm: Int16Array): string {
    const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

function base64ToFloat32(base64: string): Float32Array {
    const binary = atob(base64);
    const byteLength = binary.length;
    const bytes = new Uint8Array(byteLength);
    for (let i = 0; i < byteLength; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(byteLength / 2));
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
        float32[i] = int16[i]! / 32768;
    }
    return float32;
}

function computeRmsLevel(samples: Float32Array): number {
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
        const v = samples[i]!;
        sum += v * v;
    }
    const rms = Math.sqrt(sum / Math.max(1, samples.length));
    return Math.min(1, rms * 3.5);
}

export function Interview() {
    const { interviewId } = useParams();
    const navigate = useNavigate();

    const [status, setStatus] = useState<Status>("connecting");
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [currentStage, setCurrentStage] = useState(1);
    const [savedCount, setSavedCount] = useState(0);
    const [companyName, setCompanyName] = useState("Tech Company, Inc.");
    const [toolNotice, setToolNotice] = useState<{ kind: "saved" | "rag"; text: string } | null>(
        null,
    );
    const [aiLevel, setAiLevel] = useState(0);
    const [userLevel, setUserLevel] = useState(0);
    const [caption, setCaption] = useState<{ speaker: "Assistant" | "User"; text: string } | null>(
        null,
    );

    const socketRef = useRef<WebSocket | null>(null);
    const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
    const userStreamRef = useRef<MediaStream | null>(null);
    const inputCtxRef = useRef<AudioContext | null>(null);
    const outputCtxRef = useRef<AudioContext | null>(null);
    const processorRef = useRef<ScriptProcessorNode | null>(null);
    const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
    const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
    const nextPlayTimeRef = useRef(0);
    const rafRef = useRef<number | null>(null);
    const noticeTimerRef = useRef<number | null>(null);
    const autoEndTimerRef = useRef<number | null>(null);
    const userLevelRef = useRef(0);
    const endingRef = useRef(false);

    useEffect(() => {
        let cancelled = false;

        const showToolNotice = (kind: "saved" | "rag", text: string) => {
            setToolNotice({ kind, text });
            if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
            noticeTimerRef.current = window.setTimeout(() => {
                setToolNotice(null);
            }, 3500);
        };

        const stopAiPlayback = () => {
            for (const src of activeSourcesRef.current) {
                try {
                    src.stop();
                } catch {
                    // Already stopped.
                }
            }
            activeSourcesRef.current.clear();
            if (outputCtxRef.current) {
                nextPlayTimeRef.current = outputCtxRef.current.currentTime;
            }
        };

        (async () => {
            try {
                // 1. Capture microphone.
                const ms = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        echoCancellation: true,
                        noiseSuppression: true,
                        autoGainControl: true,
                        channelCount: 1,
                    },
                });
                if (cancelled) {
                    ms.getTracks().forEach((t) => t.stop());
                    return;
                }
                userStreamRef.current = ms;

                // 2. Output AudioContext + Analyser for AI playback & orb meter.
                const outputCtx = new AudioContext();
                outputCtxRef.current = outputCtx;
                await outputCtx.resume().catch(() => {});

                const aiAnalyser = outputCtx.createAnalyser();
                aiAnalyser.fftSize = 512;
                aiAnalyser.smoothingTimeConstant = 0.8;
                aiAnalyser.connect(outputCtx.destination);
                const aiData = new Uint8Array(aiAnalyser.fftSize);

                const scheduleAiAudio = (base64Pcm: string) => {
                    const samples = base64ToFloat32(base64Pcm);
                    if (samples.length === 0) return;

                    const buffer = outputCtx.createBuffer(1, samples.length, OUTPUT_SAMPLE_RATE);
                    buffer.getChannelData(0).set(samples);

                    const src = outputCtx.createBufferSource();
                    src.buffer = buffer;
                    src.connect(aiAnalyser);

                    const now = outputCtx.currentTime;
                    const startAt = Math.max(now + 0.02, nextPlayTimeRef.current);
                    src.start(startAt);
                    nextPlayTimeRef.current = startAt + buffer.duration;

                    activeSourcesRef.current.add(src);
                    src.onended = () => {
                        activeSourcesRef.current.delete(src);
                    };
                };

                // 3. Connect WebSocket to backend Gemini Live proxy.
                const socket = new WebSocket(
                    `${WS_BACKEND_URL}/ws/interview?interviewId=${encodeURIComponent(interviewId ?? "")}`,
                );
                socketRef.current = socket;

                socket.onmessage = (event) => {
                    if (cancelled) return;
                    try {
                        const msg = JSON.parse(event.data);
                        if (msg.type === "ready") {
                            if (typeof msg.stage === "number") setCurrentStage(msg.stage);
                            if (typeof msg.companyName === "string") setCompanyName(msg.companyName);
                            setStatus("live");
                            startMicStreaming(ms, socket);
                            startBrowserEnglishStt(socket);
                        } else if (msg.type === "audio" && msg.data) {
                            scheduleAiAudio(msg.data);
                        } else if (msg.type === "interrupted") {
                            stopAiPlayback();
                        } else if (msg.type === "tool") {
                            if (msg.name === "record_answer") {
                                setSavedCount((c) => Math.max(c + 1, Number(msg.stage) || 1));
                                if (typeof msg.nextStage === "number") {
                                    setCurrentStage(msg.nextStage);
                                }
                                showToolNotice("saved", `Saved answer for stage ${msg.stage}`);
                            } else if (msg.name === "search_company_info") {
                                showToolNotice("rag", "Checking company knowledge base…");
                            } else if (msg.name === "end_interview") {
                                showToolNotice("saved", "Wrapping up interview…");
                            }
                        } else if (msg.type === "auto_end") {
                            if (endingRef.current) return;
                            endingRef.current = true;
                            setStatus("ending");
                            // Stop mic capture immediately while letting the AI farewell finish playing.
                            if (recognitionRef.current) {
                                try {
                                    recognitionRef.current.stop();
                                } catch {
                                    // Already stopped.
                                }
                                recognitionRef.current = null;
                            }
                            processorRef.current?.disconnect();
                            sourceNodeRef.current?.disconnect();
                            userStreamRef.current?.getTracks().forEach((t) => t.stop());

                            const ctx = outputCtxRef.current;
                            const remainingMs = ctx
                                ? Math.max(0, (nextPlayTimeRef.current - ctx.currentTime) * 1000)
                                : 0;
                            autoEndTimerRef.current = window.setTimeout(() => {
                                if (socket.readyState === WebSocket.OPEN) {
                                    socket.send(JSON.stringify({ type: "end" }));
                                }
                                setTimeout(() => {
                                    cleanup();
                                    navigate(`/result/${interviewId}`);
                                }, 400);
                            }, remainingMs + 700);
                        } else if (msg.type === "transcript" && msg.text) {
                            const cleaned = sanitizeTranscript(msg.text);
                            if (!cleaned) return;
                            const hasLeadingSpace = /^\s/.test(msg.text);
                            setCaption((prev) => {
                                if (prev && prev.speaker === msg.speaker) {
                                    const join =
                                        hasLeadingSpace || !/^[.,!?;:'")]/.test(cleaned)
                                            ? " "
                                            : "";
                                    return {
                                        speaker: msg.speaker,
                                        text: `${prev.text}${join}${cleaned}`.slice(-180),
                                    };
                                }
                                return { speaker: msg.speaker, text: cleaned };
                            });
                        } else if (msg.type === "error") {
                            setErrorMessage(msg.message || "Interview connection error");
                            setStatus("error");
                        }
                    } catch {
                        // Ignore malformed messages.
                    }
                };

                socket.onerror = () => {
                    if (cancelled || endingRef.current) return;
                    setErrorMessage(
                        "Unable to connect to the interview backend. Make sure the backend is running on port 3001.",
                    );
                    setStatus("error");
                };

                socket.onclose = (event) => {
                    if (cancelled || endingRef.current) return;
                    if (event.code !== 1000) {
                        setErrorMessage(event.reason || "Interview session disconnected.");
                        setStatus("error");
                    }
                };

                // 4. Animation loop drives both orb volume meters.
                const tick = () => {
                    aiAnalyser.getByteTimeDomainData(aiData);
                    let sum = 0;
                    for (let i = 0; i < aiData.length; i++) {
                        const v = (aiData[i]! - 128) / 128;
                        sum += v * v;
                    }
                    const aiRms = Math.sqrt(sum / aiData.length);
                    setAiLevel(Math.min(1, aiRms * 3.5));
                    setUserLevel(userLevelRef.current);
                    rafRef.current = requestAnimationFrame(tick);
                };
                rafRef.current = requestAnimationFrame(tick);
            } catch (err) {
                if (cancelled) return;
                const msg =
                    err instanceof Error && err.name === "NotAllowedError"
                        ? "Microphone access was denied. Please allow microphone permissions and try again."
                        : "Failed to initialize audio or connect to the interview.";
                setErrorMessage(msg);
                setStatus("error");
            }
        })();

        function startMicStreaming(stream: MediaStream, socket: WebSocket) {
            const inputCtx = new AudioContext();
            inputCtxRef.current = inputCtx;
            void inputCtx.resume().catch(() => {});

            const source = inputCtx.createMediaStreamSource(stream);
            sourceNodeRef.current = source;

            const processor = inputCtx.createScriptProcessor(4096, 1, 1);
            processorRef.current = processor;

            processor.onaudioprocess = (e) => {
                const input = e.inputBuffer.getChannelData(0);
                let rmsSum = 0;
                for (let i = 0; i < input.length; i++) {
                    rmsSum += input[i]! * input[i]!;
                }
                const rawRms = Math.sqrt(rmsSum / Math.max(1, input.length));
                userLevelRef.current = computeRmsLevel(input);

                if (socket.readyState !== WebSocket.OPEN) return;
                // Gentle noise gate: send silence below floor to avoid <noise> hallucinations while keeping VAD steady.
                const pcm16 =
                    rawRms < MIC_NOISE_GATE_RMS
                        ? new Int16Array(Math.round(input.length / (inputCtx.sampleRate / TARGET_INPUT_SAMPLE_RATE)))
                        : downsampleToInt16(input, inputCtx.sampleRate, TARGET_INPUT_SAMPLE_RATE);
                socket.send(
                    JSON.stringify({
                        type: "audio",
                        data: int16ToBase64(pcm16),
                    }),
                );
            };

            source.connect(processor);
            const muteGain = inputCtx.createGain();
            muteGain.gain.value = 0;
            processor.connect(muteGain);
            muteGain.connect(inputCtx.destination);
        }

        function startBrowserEnglishStt(socket: WebSocket) {
            const w = window as unknown as {
                SpeechRecognition?: SpeechRecognitionCtor;
                webkitSpeechRecognition?: SpeechRecognitionCtor;
            };
            const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
            if (!Ctor) return; // Fallback cleanly to sanitized Gemini inputTranscription.

            const recognition = new Ctor();
            recognition.continuous = true;
            recognition.interimResults = true;
            recognition.lang = "en-IN";
            recognitionRef.current = recognition;

            let failedHard = false;

            recognition.onresult = (event) => {
                let interim = "";
                for (let i = event.resultIndex; i < event.results.length; i++) {
                    const result = event.results[i];
                    const text = sanitizeTranscript(result?.[0]?.transcript ?? "");
                    if (!text) continue;
                    if (result?.isFinal) {
                        if (socket.readyState === WebSocket.OPEN) {
                            socket.send(JSON.stringify({ type: "user_transcript", text }));
                        }
                        setCaption({ speaker: "User", text });
                    } else {
                        interim += (interim ? " " : "") + text;
                    }
                }
                if (interim) {
                    setCaption({ speaker: "User", text: interim });
                }
            };

            recognition.onerror = (event) => {
                if (
                    event.error === "not-allowed" ||
                    event.error === "service-not-allowed" ||
                    event.error === "audio-capture"
                ) {
                    failedHard = true;
                    if (socket.readyState === WebSocket.OPEN) {
                        socket.send(JSON.stringify({ type: "stt_mode", active: false }));
                    }
                }
            };

            recognition.onend = () => {
                if (cancelled || endingRef.current || failedHard) return;
                try {
                    recognition.start();
                } catch {
                    // Ignore restart race if already running or stopped.
                }
            };

            try {
                recognition.start();
                if (socket.readyState === WebSocket.OPEN) {
                    socket.send(JSON.stringify({ type: "stt_mode", active: true }));
                }
            } catch {
                // Keep Gemini fallback active.
            }
        }

        return () => {
            cancelled = true;
            if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
            if (autoEndTimerRef.current) window.clearTimeout(autoEndTimerRef.current);
            cleanup();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [interviewId]);

    function cleanup() {
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        rafRef.current = null;

        for (const src of activeSourcesRef.current) {
            try {
                src.stop();
            } catch {
                // Already stopped.
            }
        }
        activeSourcesRef.current.clear();

        if (recognitionRef.current) {
            try {
                recognitionRef.current.stop();
            } catch {
                // Already stopped.
            }
            recognitionRef.current = null;
        }

        processorRef.current?.disconnect();
        sourceNodeRef.current?.disconnect();
        processorRef.current = null;
        sourceNodeRef.current = null;

        userStreamRef.current?.getTracks().forEach((t) => t.stop());
        userStreamRef.current = null;

        if (socketRef.current) {
            if (socketRef.current.readyState === WebSocket.OPEN) {
                socketRef.current.close(1000, "Client left");
            }
            socketRef.current = null;
        }

        inputCtxRef.current?.close().catch(() => {});
        outputCtxRef.current?.close().catch(() => {});
        inputCtxRef.current = null;
        outputCtxRef.current = null;
    }

    function endInterview() {
        if (autoEndTimerRef.current) {
            window.clearTimeout(autoEndTimerRef.current);
            autoEndTimerRef.current = null;
        }
        endingRef.current = true;
        setStatus("ending");
        const socket = socketRef.current;
        if (socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "end" }));
        }
        setTimeout(() => {
            cleanup();
            navigate(`/result/${interviewId}`);
        }, 450);
    }

    const aiSpeaking = aiLevel > 0.05 && aiLevel >= userLevel;
    const userSpeaking = userLevel > 0.05 && userLevel > aiLevel;

    return (
        <main className="flex h-screen w-screen flex-col overflow-hidden">
            {/* Header */}
            <header className="flex flex-wrap items-center justify-between gap-3 px-6 py-5">
                <div className="flex items-center gap-2 text-sm font-medium">
                    <span className="relative flex size-2.5">
                        <span
                            className={
                                status === "live"
                                    ? "absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75"
                                    : "hidden"
                            }
                        />
                        <span
                            className={
                                "relative inline-flex size-2.5 rounded-full " +
                                (status === "live"
                                    ? "bg-emerald-400"
                                    : status === "error"
                                      ? "bg-rose-500"
                                      : "bg-amber-400")
                            }
                        />
                    </span>
                    {status === "connecting"
                        ? "Connecting…"
                        : status === "ending"
                          ? "Wrapping up…"
                          : status === "error"
                            ? "Connection error"
                            : "Interview live"}
                </div>

                {/* Stage progress indicator */}
                {status === "live" && (
                    <div className="flex items-center gap-1.5">
                        {STAGE_LABELS.map((label, idx) => {
                            const stageNum = idx + 1;
                            const done = stageNum < currentStage || stageNum <= savedCount;
                            const active = stageNum === currentStage;
                            return (
                                <span
                                    key={label}
                                    className={cn(
                                        "rounded-full border px-2.5 py-0.5 text-xs transition-colors",
                                        active
                                            ? "border-primary bg-primary/15 font-medium text-foreground"
                                            : done
                                              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                                              : "border-border/60 text-muted-foreground",
                                    )}
                                >
                                    {label}
                                </span>
                            );
                        })}
                    </div>
                )}

                <span className="text-sm text-muted-foreground">{companyName}</span>
            </header>

            {/* Stage */}
            <div className="flex flex-1 flex-col items-center justify-center gap-8 px-6">
                {status === "connecting" ? (
                    <div className="flex flex-col items-center gap-3 text-muted-foreground">
                        <Loader2 className="size-7 animate-spin" />
                        <p className="text-sm">Setting up your interview & microphone…</p>
                    </div>
                ) : status === "error" ? (
                    <div className="flex max-w-md flex-col items-center gap-4 text-center">
                        <AlertCircle className="size-8 text-rose-500" />
                        <p className="text-sm text-muted-foreground">{errorMessage}</p>
                        <Button variant="outline" onClick={() => navigate("/")}>
                            Back to home
                        </Button>
                    </div>
                ) : (
                    <>
                        <div className="flex w-full max-w-3xl items-center justify-center gap-12 sm:gap-24">
                            <VoiceOrb
                                level={aiLevel}
                                speaking={aiSpeaking}
                                label="Interviewer"
                                sublabel={aiSpeaking ? "Speaking" : "Listening"}
                                icon={Bot}
                                accent="violet"
                            />
                            <VoiceOrb
                                level={userLevel}
                                speaking={userSpeaking}
                                label="You"
                                sublabel={userSpeaking ? "Speaking" : "Mic on"}
                                icon={User}
                                accent="emerald"
                            />
                        </div>

                        {toolNotice && (
                            <div className="inline-flex items-center gap-2 rounded-full border border-border bg-card/70 px-3 py-1 text-xs text-muted-foreground backdrop-blur">
                                {toolNotice.kind === "saved" ? (
                                    <CheckCircle2 className="size-3.5 text-emerald-400" />
                                ) : (
                                    <Search className="size-3.5 text-violet-400" />
                                )}
                                {toolNotice.text}
                            </div>
                        )}

                        {caption && (
                            <p className="max-w-xl text-center text-sm text-muted-foreground">
                                <span className="font-medium text-foreground/80">
                                    {caption.speaker === "Assistant" ? "Interviewer: " : "You: "}
                                </span>
                                {caption.text}
                            </p>
                        )}
                    </>
                )}
            </div>

            {/* Controls */}
            <footer className="flex justify-center px-6 py-8">
                <Button
                    variant="destructive"
                    size="lg"
                    onClick={endInterview}
                    disabled={status === "ending" || status === "error"}
                    className="gap-2 rounded-full px-6"
                >
                    {status === "ending" ? (
                        <Loader2 className="size-4 animate-spin" />
                    ) : (
                        <PhoneOff className="size-4" />
                    )}
                    End interview
                </Button>
            </footer>
        </main>
    );
}
