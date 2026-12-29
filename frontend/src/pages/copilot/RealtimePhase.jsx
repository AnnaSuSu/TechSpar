import { useCallback, useEffect, useRef, useState } from "react";
import {
  Brain,
  Loader2,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Send,
  Sparkles,
} from "lucide-react";

import useCopilotStream from "../../hooks/useCopilotStream";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";

import SessionHistory from "./SessionHistory";
import CopilotPanel from "./CopilotPanel";

export default function RealtimePhase({ prepId, onBack }) {
  const [ended, setEnded] = useState(false);
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState("");
  const [sessionId] = useState(() => crypto.randomUUID().slice(0, 12));
  const [conversation, setConversation] = useState([]);
  const [manualInput, setManualInput] = useState("");
  const [currentUpdate, setCurrentUpdate] = useState(null);
  const [riskAlert, setRiskAlert] = useState(null);
  const [streamingAnswer, setStreamingAnswer] = useState("");
  const [answerLoading, setAnswerLoading] = useState(false);
  const [answerStreaming, setAnswerStreaming] = useState(false);
  const [hrProfile, setHrProfile] = useState(null);
  const [monitorData, setMonitorData] = useState(null);
  const [perfMetrics, setPerfMetrics] = useState(null);
  const [inputRole, setInputRole] = useState("hr");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [progressMsg, setProgressMsg] = useState("连接中...");
  const [started, setStarted] = useState(false);
  const [microphoneId, setMicrophoneId] = useState("");
  const [microphones, setMicrophones] = useState([]);
  const chatEndRef = useRef(null);

  const handleUpdate = useCallback((msg) => {
    switch (msg.type) {
      case "copilot_update":
        setCurrentUpdate(msg);
        setStreamingAnswer("");
        setAnswerLoading(true);
        setAnswerStreaming(false);
        setPerfMetrics(null);
        break;
      case "answer_chunk":
        setStreamingAnswer((prev) => prev + (msg.text || ""));
        setAnswerLoading(false);
        setAnswerStreaming(true);
        break;
      case "answer_meta":
        setPerfMetrics((prev) => ({ ...prev, warming: false, firstTokenMs: msg.first_token_ms }));
        break;
      case "answer_done":
        setAnswerLoading(false);
        setAnswerStreaming(false);
        setPerfMetrics((prev) => ({ ...prev, warming: false, totalMs: msg.total_ms, chunkCount: msg.chunk_count }));
        break;
      case "hr_profile_update":
        setHrProfile(msg);
        break;
      case "monitor_update":
        setMonitorData(msg);
        break;
      case "risk_alert":
        setRiskAlert(msg);
        break;
      case "progress":
        setProgressMsg(msg.message);
        break;
      case "started":
        setStarted(true);
        setProgressMsg("");
        setPerfMetrics(null);
        break;
      case "asr_final":
        if (msg.text) {
          const role = msg.role === "candidate" ? "candidate" : "hr";
          setConversation((prev) => [...prev, { role, text: msg.text }]);
        }
        break;
      case "error":
        setAnswerLoading(false);
        setAnswerStreaming(false);
        setProgressMsg(`出错了：${msg.message}`);
        break;
    }
  }, []);

  const {
    connected,
    listening,
    starting,
    audioReady,
    audioError,
    levels,
    asrText,
    connect,
    startListening,
    stopListening,
    sendManualText,
    sendCandidateResponse,
    endSession,
  } = useCopilotStream({ prepId, onUpdate: handleUpdate });

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (!cancelled) setMicrophones(devices.filter((device) => device.kind === "audioinput"));
      } catch { /* The default microphone remains selectable before permission. */ }
    };
    void refresh();
    navigator.mediaDevices.addEventListener("devicechange", refresh);
    return () => { cancelled = true; navigator.mediaDevices.removeEventListener("devicechange", refresh); };
  }, [listening]);

  useEffect(() => {
    connect(sessionId);
  }, [connect, sessionId]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [conversation, currentUpdate]);

  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen();
    } else {
      document.documentElement.requestFullscreen();
    }
  };

  const handleManualSend = () => {
    const text = manualInput.trim();
    if (!text) return;

    if (inputRole === "hr") {
      setConversation((prev) => [...prev, { role: "hr", text }]);
      sendManualText(text);
    } else {
      setConversation((prev) => [...prev, { role: "candidate", text }]);
      sendCandidateResponse(text);
    }

    setManualInput("");
  };

  const handleKeyDown = (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      handleManualSend();
    }
  };

  const handleEnd = async () => {
    setEnding(true);
    setEndError("");
    try { await endSession(); }
    catch (error) { setEndError(error.message); }
    finally { setEnding(false); setEnded(true); }
  };

  if (ended) return (
    <div className="flex-1 overflow-y-auto px-5 py-8 max-w-4xl w-full mx-auto space-y-6">
      <div><h1 className="text-2xl font-semibold">面试已结束</h1><p className="mt-2 text-sm text-dim">可以保留实战记录，或手动生成复盘并写回长期画像。结束时尚未识别完成的最后一句不会被保存，可在对话中核对。</p></div>
      {endError && <p role="alert" className="text-sm text-red">{endError}</p>}
      <SessionHistory prepId={prepId} initialSessionId={sessionId} />
      <Button variant="outline" onClick={onBack}>返回准备详情</Button>
    </div>
  );

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-b border-border shrink-0 bg-card">
        <div className="flex items-center gap-3">
          <Brain size={20} className="text-primary" />
          <span className="font-semibold text-sm">面试 Copilot</span>
          <Badge variant={connected ? "success" : "destructive"} className="shrink-0">
            <span className={cn("inline-block w-1.5 h-1.5 rounded-full mr-1.5", connected ? "bg-green" : "bg-red")} />
            {connected ? "已连接" : "未连接"}
          </Badge>
          {perfMetrics && (
            <div className="flex items-center gap-1.5 text-xs text-dim tabular-nums ml-2 bg-card border border-border/50 rounded-full px-2.5 py-1">
              {perfMetrics.warming ? (
                <>
                  <Loader2 size={10} className="animate-spin text-primary/50" />
                  <span>正在测量响应时间…</span>
                </>
              ) : (
                <>
                  <Sparkles size={10} className="text-primary/50" />
                  <span>{(perfMetrics.firstTokenMs / 1000).toFixed(1)}s 首次响应</span>
                  {perfMetrics.totalMs > 0 && (
                    <>
                      <span className="text-border">·</span>
                      <span>{(perfMetrics.totalMs / 1000).toFixed(1)}s 总耗时</span>
                    </>
                  )}
                </>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant={listening ? "destructive" : "outline"}
            className="rounded-lg"
            onClick={listening || starting ? stopListening : () => startListening(microphoneId)}
            disabled={!connected || !started || !audioReady}
          >
            {listening ? <MicOff size={14} className="mr-1.5" /> : <Mic size={14} className="mr-1.5" />}
            {starting ? "取消授权" : listening ? "停止采集" : "开始双路采集"}
          </Button>
          <Button size="icon" variant="ghost" className="rounded-lg h-9 w-9" aria-label={isFullscreen ? "退出全屏" : "进入全屏"} onClick={toggleFullscreen}>
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </Button>
          <Button size="sm" variant="ghost" className="rounded-lg" onClick={handleEnd} disabled={ending} title="请等最后一句识别完成后再结束，正在识别的内容不会保存">
            {ending ? "正在保存记录..." : "结束面试"}
          </Button>
        </div>
      </div>

      <div className="px-5 py-3 border-b border-border space-y-3 shrink-0">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label htmlFor="copilot-microphone">你的麦克风</label>
          <select id="copilot-microphone" className="rounded-lg border border-border bg-card px-3 py-2" value={microphoneId} disabled={listening || starting} onChange={(event) => setMicrophoneId(event.target.value)}>
            <option value="">系统默认麦克风</option>
            {microphones.filter((device) => device.deviceId && device.deviceId !== "default").map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `麦克风 ${index + 1}`}</option>)}
          </select>
          <span className="text-xs text-dim">对方声音来自电脑播放的会议音频。建议戴耳机，并关闭音乐和通知声音。</span>
        </div>
        <div className="grid grid-cols-2 gap-4">
          {[['microphone', '自己 · 麦克风'], ['system', '对方 · 系统音频']].map(([source, label]) => (
            <div key={source} className="rounded-lg border border-border px-3 py-2 text-xs">
              <div className="flex justify-between gap-2"><span>{label}</span><span className="text-dim">{!listening ? '未采集' : levels[source].active ? '收到声音' : levels[source].heard ? '当前安静' : '尚未检测到声音'}</span></div>
              <meter className="mt-2 h-2 w-full" min="0" max="1" value={Math.min(1, levels[source].rms * 5)} aria-label={`${label}音量`} />
            </div>
          ))}
        </div>
        {listening && (!levels.system.heard || !levels.microphone.heard) && <p className="text-xs text-dim">请说一句话，并让会议播放声音，确认两路都有音量。若对方一路始终无声，请检查系统音频授权。</p>}
        {audioError && <div role="alert" className="text-sm text-red">{audioError}</div>}
        {audioError && <div className="flex gap-3 text-xs"><button onClick={() => window.techsparDesktop?.openAudioSettings?.('microphone')}>打开麦克风设置</button><button onClick={() => window.techsparDesktop?.openAudioSettings?.('system')}>打开系统音频设置</button></div>}
      </div>

      {progressMsg && (
        <div className="px-5 py-2.5 bg-card border-b border-border text-sm text-dim flex items-center gap-2 shrink-0">
          <Loader2 size={14} className="animate-spin" /> {progressMsg}
        </div>
      )}

      <div className="flex-1 flex overflow-hidden">
        <div className="flex-1 flex flex-col border-r border-border min-w-0">
          {(asrText.hr || asrText.candidate) && (
            <div className="px-5 py-2.5 bg-card border-b border-border/50 text-sm text-dim shrink-0">
              {asrText.hr && <p>面试官：{asrText.hr}</p>}
              {asrText.candidate && <p>我：{asrText.candidate}</p>}
            </div>
          )}

          <div className="grid shrink-0 grid-cols-2 gap-3 border-b border-border bg-card px-5 py-3">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-text">{monitorData?.phase || "监听引擎"}</div>
              <p className="mt-1 line-clamp-2 text-xs leading-5 text-dim">
                {monitorData?.strategy_tip || "等待对话开始…"}
              </p>
            </div>
            <div className="min-w-0 border-l border-border pl-3">
              <div className="text-[13px] font-medium text-text">面试官风格</div>
              <p className="mt-1 line-clamp-2 text-xs leading-5 text-dim">
                {hrProfile ? `${hrProfile.style} · ${hrProfile.advice}` : "正在收集对话信息（0/3 轮）"}
              </p>
            </div>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
            {conversation.length === 0 && started && (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <Mic size={24} className="mb-3 text-dim" />
                <p className="text-sm font-medium text-text">准备就绪，等待对话</p>
                <p className="mt-1.5 text-xs text-dim">开始采集音频，或在下方手动输入面试官的问题。</p>
              </div>
            )}
            {conversation.length === 0 && !started && (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-dim">
                <Loader2 size={22} className="animate-spin" />
                正在连接辅助引擎…
              </div>
            )}
            {conversation.map((msg, index) => (
              <div
                key={index}
                className={cn(
                  "text-sm rounded-lg px-4 py-3 max-w-[85%] shadow-sm",
                  msg.role === "hr" ? "bg-card border border-border/60" : "bg-primary/15 ml-auto border border-primary/10"
                )}
              >
                <span className="mb-1 block text-xs font-medium text-dim">
                  {msg.role === "hr" ? "面试官" : "我"}
                </span>
                <span className="leading-relaxed">{msg.text}</span>
              </div>
            ))}
            <div ref={chatEndRef} />
          </div>

          <div className="px-5 py-4 border-t border-border shrink-0 flex gap-3 bg-card md:px-6">
            <Button
              size="sm"
              variant={inputRole === "hr" ? "outline" : "secondary"}
              className="h-10 min-w-16 shrink-0 rounded-lg"
              title="切换发言人"
              onClick={() => setInputRole(inputRole === "hr" ? "candidate" : "hr")}
              disabled={!connected || !started}
            >
              {inputRole === "hr" ? "面试官" : "我"}
            </Button>
            <Input
              className="h-10"
              aria-label={inputRole === "hr" ? "面试官的问题" : "我的回答"}
              placeholder={inputRole === "hr" ? "手动输入面试官的问题…" : "记录你的回答…"}
              value={manualInput}
              onChange={(event) => setManualInput(event.target.value)}
              onKeyDown={handleKeyDown}
              disabled={!connected || !started}
            />
            <Button
              size="icon"
              className="h-10 w-10 shrink-0 rounded-lg"
              aria-label="发送"
              onClick={handleManualSend}
              disabled={!manualInput.trim() || !started}
            >
              <Send size={16} />
            </Button>
          </div>
        </div>

        <div className="w-[340px] xl:w-[420px] shrink-0 overflow-y-auto bg-card border-l border-border/50">
          <CopilotPanel
            update={currentUpdate}
            riskAlert={riskAlert}
            streamingAnswer={streamingAnswer}
            answerLoading={answerLoading}
            answerStreaming={answerStreaming}
            monitorData={monitorData}
          />
        </div>
      </div>
    </div>
  );
}
