import { useRef, useState } from "react";
import { FileText, Loader2, Mic, Upload, User, Users } from "lucide-react";
import { transcribeRecording, analyzeRecording } from "../api/interview";
import useTaskStatus from "../hooks/useTaskStatus";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import PageContainer from "@/components/PageContainer";
import PageHeader from "@/components/PageHeader";
import { statusToneClasses } from "@/lib/statusTone";

const RECORDING_MODES = [
  { key: "dual", label: "双人对话", sub: "面试官提问，你来回答", Icon: Users },
  { key: "solo", label: "单人录音", sub: "自我介绍或技术讲解", Icon: User },
];

function formatFileSize(size) {
  if (!size) return null;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function buildStatus({ inputTab, audioFile, transcriptCount, transcribing, analyzing, submitted }) {
  if (submitted) return { label: "已提交", tone: "green", hint: "正在生成复盘结果" };
  if (analyzing) return { label: "分析中", tone: "blue", hint: "正在生成复盘结果" };
  if (transcribing) return { label: "转写中", tone: "blue", hint: "正在把录音转成文本" };
  if (transcriptCount > 0) return { label: "可分析", tone: "green", hint: "文本已准备好" };
  if (inputTab === "upload" && audioFile) return { label: "待转写", tone: "amber", hint: "先把录音转成文本" };
  if (inputTab === "paste") return { label: "待粘贴", tone: "neutral", hint: "先输入可分析文本" };
  return { label: "待上传", tone: "neutral", hint: "先选择录音文件" };
}

export default function RecordingAnalysis() {
  const { startTask } = useTaskStatus();
  const fileRef = useRef(null);

  const [recordingMode, setRecordingMode] = useState("dual");
  const [inputTab, setInputTab] = useState("upload");
  const [transcript, setTranscript] = useState("");
  const [audioFile, setAudioFile] = useState(null);
  const [company, setCompany] = useState("");
  const [position, setPosition] = useState("");
  const [transcribing, setTranscribing] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState(null);

  const transcriptCount = transcript.trim().length;
  const canTranscribe = inputTab === "upload" && !!audioFile && transcriptCount === 0 && !transcribing && !analyzing;
  const canAnalyze = transcriptCount > 0 && !transcribing && !analyzing && !submitted;
  const status = buildStatus({ inputTab, audioFile, transcriptCount, transcribing, analyzing, submitted });

  const handleFileChange = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setAudioFile(file);
    setTranscript("");
    setInputTab("upload");
    setError(null);
  };

  const handleTranscribe = async () => {
    if (!audioFile) return;
    setTranscribing(true);
    setError(null);
    try {
      const data = await transcribeRecording(audioFile, recordingMode);
      setTranscript(data.transcript || "");
    } catch (err) {
      setError("转写失败: " + err.message);
    } finally {
      setTranscribing(false);
    }
  };

  const handleAnalyze = async () => {
    if (!transcript.trim()) return;
    setAnalyzing(true);
    setError(null);
    try {
      const data = await analyzeRecording(transcript, recordingMode, company || null, position || null);
      setSubmitted(true);
      startTask(data.session_id, "recording", "录音复盘生成中");
    } catch (err) {
      setError("分析失败: " + err.message);
    } finally {
      setAnalyzing(false);
    }
  };

  return (
    <PageContainer size="default">
      <div className="mx-auto max-w-3xl space-y-5">
        <PageHeader
          icon={<Mic size={21} />}
          title="录音复盘"
          description="上传录音或粘贴文字，确认内容后生成面试复盘。"
        />
        <Card>
          <CardContent className="space-y-5 p-5 md:p-6">
            <fieldset>
              <legend className="mb-2 text-[13px] font-medium text-text">录音模式</legend>
              <div className="grid grid-cols-2 gap-3">
                {RECORDING_MODES.map(({ key, label, sub, Icon }) => (
                  <label
                    key={key}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg border p-3 transition-colors sm:gap-3",
                      recordingMode === key ? "border-primary bg-primary/5" : "border-border hover:bg-hover"
                    )}
                  >
                    <Icon size={18} className="hidden shrink-0 text-dim sm:block" />
                    <span className="flex-1">
                      <span className="block text-sm font-medium">{label}</span>
                      <span className="mt-0.5 block text-xs text-dim">{sub}</span>
                    </span>
                    <input
                      type="radio"
                      name="recording-mode"
                      value={key}
                      checked={recordingMode === key}
                      onChange={() => setRecordingMode(key)}
                      className="accent-primary"
                    />
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="recording-company">公司</Label>
                <Input
                  id="recording-company"
                  placeholder="例：字节跳动"
                  value={company}
                  onChange={(event) => setCompany(event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="recording-position">岗位</Label>
                <Input
                  id="recording-position"
                  placeholder="例：后端开发实习"
                  value={position}
                  onChange={(event) => setPosition(event.target.value)}
                />
              </div>
            </div>

            <div className="space-y-3">
              <div role="group" aria-label="输入方式" className="inline-flex gap-1 rounded-lg bg-hover p-1">
                {["upload", "paste"].map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    aria-pressed={inputTab === tab}
                    className={cn(
                      "rounded-lg px-4 py-1.5 text-sm transition-colors",
                      inputTab === tab ? "bg-card font-medium text-text shadow-sm" : "text-dim hover:text-text"
                    )}
                    onClick={() => {
                      setInputTab(tab);
                      setError(null);
                    }}
                  >
                    {tab === "upload" ? "上传录音" : "粘贴文字"}
                  </button>
                ))}
              </div>

              {inputTab === "upload" && (
                <>
                  <button
                    type="button"
                    className="flex w-full flex-col items-center gap-2 rounded-lg border border-dashed border-border p-6 text-center transition-colors hover:border-primary hover:bg-hover"
                    onClick={() => fileRef.current?.click()}
                  >
                    {audioFile ? <FileText size={22} className="text-primary" /> : <Upload size={22} className="text-dim" />}
                    <span className="max-w-full break-all text-sm font-medium">{audioFile ? audioFile.name : "点击上传音频文件"}</span>
                    <span className="text-xs text-dim">
                      {audioFile ? `${formatFileSize(audioFile.size)} · 点击可重新选择文件` : "支持 mp3、wav、m4a、webm 等常见格式"}
                    </span>
                  </button>
                  <input ref={fileRef} type="file" accept="audio/*" className="hidden" onChange={handleFileChange} />
                  <p className="text-xs leading-5 text-dim">建议使用完整面试录音，转写完成后可编辑修正再开始分析。</p>
                </>
              )}
            </div>

            {(inputTab === "paste" || transcriptCount > 0) && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="recording-transcript">{inputTab === "upload" ? "转写结果" : "待分析文本"}</Label>
                  <span className="text-xs tabular-nums text-dim">{transcriptCount} 字</span>
                </div>
                <Textarea
                  id="recording-transcript"
                  className="min-h-[340px] resize-y rounded-lg leading-7"
                  placeholder={
                    recordingMode === "dual"
                      ? "粘贴面试对话记录。\n\n示例：\n面试官：请介绍一下你自己\n我：我是..."
                      : "粘贴你的技术表达、项目复盘或自我介绍内容。"
                  }
                  value={transcript}
                  onChange={(event) => setTranscript(event.target.value)}
                />
              </div>
            )}

            {error && <p role="alert" className="text-sm text-red">{error}</p>}
            <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
              <div role="status" className="flex items-center gap-2 text-xs text-dim">
                <span className={cn("rounded-full border px-2.5 py-1", statusToneClasses(status.tone))}>{status.label}</span>
                {status.hint}
              </div>
              <Button
                disabled={!canTranscribe && !canAnalyze}
                onClick={canTranscribe ? handleTranscribe : handleAnalyze}
              >
                {(transcribing || analyzing) && <Loader2 size={16} className="animate-spin" />}
                {transcribing ? "转写中…" : analyzing ? "分析中…" : inputTab === "upload" && !transcriptCount ? "先转写这段录音" : "开始分析"}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </PageContainer>
  );
}
