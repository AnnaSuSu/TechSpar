import { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  FileText,
  Loader2,
  Radio,
  Sparkles,
  User,
} from "lucide-react";

import { getCopilotPrepStatus, startCopilotPrep } from "../../api/copilot";
import { getProfile, getResumeStatus } from "../../api/interview";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { statusToneClasses } from "@/lib/statusTone";

import SessionHistory from "./SessionHistory";
import PrepResultCards from "./PrepResultCards";
import { isActiveObservedWeakPoint } from "../profile/derive";
import { PAGE_CLASS, formatFileSize } from "./shared";

function prepStatus(status, prepId, submitting, error) {
  if (status?.status === "done") return { label: "已就绪", tone: "green", hint: "分析完成，可以开启实时面试辅助。" };
  if (status?.status === "error") return { label: "准备失败", tone: "amber", hint: "请返回列表重新准备。" };
  if (status?.status === "running") return { label: "分析中", tone: "blue", hint: status.progress || "正在分析岗位要求和简历匹配度。" };
  if (submitting) return { label: "提交中", tone: "blue", hint: "正在创建面试准备。" };
  if (prepId && error) return { label: "加载失败", tone: "amber", hint: "请返回列表后重试。" };
  if (prepId) return { label: "加载中", tone: "blue", hint: "正在获取面试准备进度。" };
  return { label: "待开始", tone: "neutral", hint: "提交后将分析岗位要求和简历匹配度。" };
}

export default function DetailView({ prepId: initialPrepId, onBack, onStartInterview }) {
  const [company, setCompany] = useState("");
  const [position, setPosition] = useState("");
  const [jdText, setJdText] = useState("");
  const [resumeFile, setResumeFile] = useState(null);
  const [loadingResume, setLoadingResume] = useState(true);
  const [profile, setProfile] = useState(null);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [prepId, setPrepId] = useState(initialPrepId);
  const [status, setStatus] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const pollRef = useRef(null);

  const isNew = !initialPrepId;
  const charCount = jdText.trim().length;
  const resumeReady = !!resumeFile;
  const canSubmit = charCount >= 50 && !submitting && !prepId;
  const isRunning = status?.status === "running";
  const isDone = status?.status === "done";
  const progress = prepStatus(status, prepId, submitting, error);
  const weakPointCount = (profile?.weak_points || []).filter(isActiveObservedWeakPoint).length;
  const topicCount = Object.keys(profile?.topic_mastery || {}).length;
  const hasProfileContext = topicCount > 0 || weakPointCount > 0;

  useEffect(() => {
    getResumeStatus()
      .then((data) => {
        if (data.has_resume) {
          setResumeFile({ filename: data.filename, size: data.size });
        }
      })
      .catch(() => {})
      .finally(() => setLoadingResume(false));

    getProfile()
      .then(setProfile)
      .catch(() => {})
      .finally(() => setLoadingProfile(false));
  }, []);

  useEffect(() => {
    if (!initialPrepId) return;

    const loadStatus = async () => {
      try {
        const data = await getCopilotPrepStatus(initialPrepId);
        setStatus(data);
        if (data.company) setCompany(data.company);
        if (data.position) setPosition(data.position);
      } catch (error) {
        setError(error.message);
      }
    };

    loadStatus();
  }, [initialPrepId]);

  useEffect(() => {
    if (!prepId || !isRunning) return;

    const poll = async () => {
      try {
        const data = await getCopilotPrepStatus(prepId);
        setStatus(data);
        if (data.status !== "running") clearInterval(pollRef.current);
        if (data.status === "error") setError(data.error || "面试准备失败");
      } catch (error) {
        setError(error.message);
        clearInterval(pollRef.current);
      }
    };

    pollRef.current = setInterval(poll, 1500);
    return () => clearInterval(pollRef.current);
  }, [prepId, isRunning]);

  const handleSubmit = async () => {
    if (!canSubmit) return;

    setError("");
    setSubmitting(true);
    try {
      const { prep_id } = await startCopilotPrep({ jdText, company, position });
      setPrepId(prep_id);
      setStatus({ status: "running", progress: "初始化中..." });
    } catch (error) {
      setError(error.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={PAGE_CLASS}>
      <button
        onClick={onBack}
        className="mb-4 flex items-center gap-1.5 text-sm text-dim transition-colors hover:text-text xl:hidden"
      >
        <ChevronLeft size={16} /> 返回列表
      </button>
      <h1 className="mb-5 text-2xl font-display font-bold text-text">
        {prepId ? "面试准备详情" : "新建面试准备"}
      </h1>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card>
            <CardContent className="space-y-5 p-5 md:p-6">
              {prepId ? (
                <dl className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <dt className="text-xs font-medium text-dim">目标公司</dt>
                    <dd className="mt-1 font-semibold">{company || "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-dim">目标岗位</dt>
                    <dd className="mt-1 font-semibold">{position || "—"}</dd>
                  </div>
                </dl>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="copilot-company">目标公司</Label>
                    <Input
                      id="copilot-company"
                      placeholder="例：字节跳动"
                      value={company}
                      onChange={(event) => setCompany(event.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="copilot-position">目标岗位</Label>
                    <Input
                      id="copilot-position"
                      placeholder="例：AI 后台开发实习生"
                      value={position}
                      onChange={(event) => setPosition(event.target.value)}
                    />
                  </div>
                </div>
              )}

              {isNew && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="copilot-jd">岗位 JD</Label>
                    <span className="text-xs tabular-nums text-dim">{charCount} 字</span>
                  </div>
                  <Textarea
                    id="copilot-jd"
                    aria-describedby="copilot-jd-hint"
                    className="min-h-[280px] resize-y rounded-lg leading-7"
                    placeholder="粘贴完整 JD，包含岗位职责、任职要求、技术栈和加分项。"
                    value={jdText}
                    onChange={(event) => setJdText(event.target.value)}
                    disabled={!!prepId}
                  />
                  <p id="copilot-jd-hint" className="text-xs leading-5 text-dim">至少 50 字，保留岗位原文有助于预测面试官的追问。</p>
                </div>
              )}

              <div className="space-y-4 border-t border-border pt-4">
                <div className="flex items-center gap-3">
                  <FileText size={16} className="shrink-0 text-dim" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-text">简历联动</div>
                    {!loadingResume && (
                      <p className="mt-1 break-words text-xs text-dim">
                        {resumeReady
                          ? [resumeFile.filename, formatFileSize(resumeFile.size)].filter(Boolean).join(" · ")
                          : "上传简历后可对照个人经历分析岗位匹配度。"}
                      </p>
                    )}
                  </div>
                  <Badge variant={resumeReady ? "blue" : "secondary"}>
                    {loadingResume ? "检查中" : resumeReady ? "已关联" : "未上传"}
                  </Badge>
                </div>
                <div className="flex items-center gap-3">
                  <User size={16} className="shrink-0 text-dim" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-text">画像联动</div>
                    {!loadingProfile && (
                      <p className="mt-1 text-xs text-dim">
                        {hasProfileContext ? `引入 ${topicCount} 个领域数据及 ${weakPointCount} 个弱点标记` : "完成模拟面试后可积累画像数据。"}
                      </p>
                    )}
                  </div>
                  <Badge variant={hasProfileContext ? "default" : "secondary"}>
                    {loadingProfile ? "加载中" : hasProfileContext ? "已加载" : "暂无"}
                  </Badge>
                </div>
              </div>
            </CardContent>
          </Card>
          {(error || status?.error) && <p role="alert" className="text-sm text-red">{error || status.error}</p>}
        </div>

        <Card className="self-start xl:sticky xl:top-6 xl:col-start-2 xl:row-span-2 xl:row-start-1">
          <CardContent className="space-y-3 p-5">
            <div role="status">
              <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs", statusToneClasses(progress.tone))}>
                {isRunning && <Loader2 size={14} className="animate-spin" />}
                {progress.label}
              </span>
              <p className="mt-2 text-[13px] leading-5 text-dim">{progress.hint}</p>
            </div>
            {isNew && !prepId && (
              <Button className="w-full" disabled={!canSubmit} onClick={handleSubmit}>
                {submitting ? (
                  <><Loader2 className="animate-spin" /> 初始化中…</>
                ) : (
                  <><Sparkles /> 开始准备</>
                )}
              </Button>
            )}
            {isDone && (
              <Button className="w-full" onClick={() => onStartInterview(prepId, status)}>
                <Radio /> 开始面试辅助
              </Button>
            )}
            <Button variant="ghost" className="w-full" onClick={onBack}>
              返回列表
            </Button>
          </CardContent>
        </Card>

        {prepId && (
          <div className="min-w-0 space-y-5">
            {isDone && <PrepResultCards status={status} />}
            <SessionHistory prepId={prepId} />
          </div>
        )}
      </div>
    </div>
  );
}
