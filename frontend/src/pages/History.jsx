import { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import ConfirmDialog from "@/components/ConfirmDialog";
import { toast } from "sonner";
import { CalendarDays, ChevronRight, CircleAlert, CircleCheck, Clock, Filter, Hash, LoaderCircle, Play, RotateCw, Trash2 } from "lucide-react";
import { getHistory, deleteSession, getInterviewTopics, retryReview } from "../api/interview";
import useTaskStatus from "../hooks/useTaskStatus";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import PageContainer from "@/components/PageContainer";
import PageHeader from "@/components/PageHeader";
import ScorePill from "@/components/ScorePill";

const PAGE_SIZE = 15;

const MODE_BADGES = {
  resume: { text: "简历面试", variant: "default" },
  topic_drill: { text: "专项训练", variant: "success" },
  jd_prep: { text: "JD 备面", variant: "blue" },
  copilot: { text: "Copilot 实战", variant: "default" },
  recording: { text: "录音复盘", variant: "blue" },
};

const FILTER_OPTIONS = [
  { key: "all", label: "全部" },
  { key: "resume", label: "简历面试" },
  { key: "topic_drill", label: "专项训练" },
  { key: "jd_prep", label: "JD 备面" },
  { key: "copilot", label: "Copilot 实战" },
  { key: "recording", label: "录音复盘" },
];

// Session lifecycle → UI affordances. Ongoing sessions with no review yet are
// shown distinctly from review-failed ones so users can take the right action.
const STATUS_META = {
  prepared: { label: "待开始训练", tone: "info", icon: Play },
  reviewed: { label: "已复盘", tone: "success", icon: CircleCheck },
  reviewing: { label: "复盘生成中", tone: "info", icon: LoaderCircle, spin: true },
  review_failed: { label: "总结失败", tone: "danger", icon: CircleAlert },
  ended: { label: "待复盘", tone: "warn", icon: RotateCw },
  ongoing: { label: "未完成", tone: "warn", icon: Play },
};

const STATUS_TONE_STYLE = {
  success: "bg-green/10 text-green border-green/30",
  info: "bg-primary/10 text-primary border-primary/30",
  danger: "bg-red/10 text-red border-red/30",
  warn: "bg-orange/10 border-orange/30 text-orange",
};

export default function History() {
  const navigate = useNavigate();
  const { startTask } = useTaskStatus();
  const [sessions, setSessions] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [modeFilter, setModeFilter] = useState("all");
  const [topicFilter, setTopicFilter] = useState("all");
  const [topics, setTopics] = useState([]);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [retrying, setRetrying] = useState({});
  const hasLoadedOnceRef = useRef(false);
  const requestIdRef = useRef(0);

  useEffect(() => {
    getInterviewTopics().then(setTopics).catch(() => {});
  }, []);

  const runHistoryQuery = useCallback(async ({ offset, reset }) => {
    const requestId = ++requestIdRef.current;

    if (reset) {
      if (hasLoadedOnceRef.current) setIsRefreshing(true);
      else setLoading(true);
    } else {
      setLoadingMore(true);
    }

    const mode = modeFilter === "all" ? null : modeFilter;
    const topic = topicFilter === "all" ? null : topicFilter;

    try {
      const data = await getHistory(PAGE_SIZE, offset, mode, topic);
      if (requestId !== requestIdRef.current) return;
      setSessions((prev) => (reset ? data.items : [...prev, ...data.items]));
      setTotal(data.total);
    } catch {
      if (requestId !== requestIdRef.current) return;
      if (reset) setSessions([]);
    } finally {
      if (requestId === requestIdRef.current) {
        if (reset) {
          setLoading(false);
          setIsRefreshing(false);
          hasLoadedOnceRef.current = true;
        } else {
          setLoadingMore(false);
        }
      }
    }
  }, [modeFilter, topicFilter]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void runHistoryQuery({ offset: 0, reset: true });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [runHistoryQuery]);

  const handleModeChange = (mode) => {
    if (mode !== "all" && mode !== "topic_drill") setTopicFilter("all");
    setModeFilter(mode);
  };

  const handleTopicChange = (value) => {
    setTopicFilter(value);
  };

  // Status dictates where a row click goes. Reviewed → /review. Anything else
  // routes back into /interview so the user can continue answering or retry review.
  const openSession = (session) => {
    if (session.status === "prepared") navigate(`/mock-interview?mode=targeted&session=${encodeURIComponent(session.session_id)}`);
    else if (session.status === "reviewed") navigate(`/review/${session.session_id}`);
    else navigate(`/interview/${session.session_id}`);
  };

  const handleRetryReview = async (event, session) => {
    event.stopPropagation();
    if (retrying[session.session_id]) return;
    setRetrying((prev) => ({ ...prev, [session.session_id]: true }));
    try {
      await retryReview(session.session_id);
      const label = session.mode === "resume"
        ? "简历面试复盘生成中"
        : session.mode === "jd_prep" ? "JD 备面复盘生成中"
          : session.mode === "copilot" ? "Copilot 实战复盘生成中"
          : session.mode === "recording" ? "录音复盘生成中" : "专项训练复盘生成中";
      const type = session.mode === "resume"
        ? "resume_review"
        : session.mode === "jd_prep" ? "jd_review"
          : session.mode === "copilot" ? "copilot_review"
          : session.mode === "recording" ? "recording" : "drill_review";
      startTask(session.session_id, type, label);
      // Optimistically reflect the new status so the row updates without a full refetch.
      setSessions((prev) => prev.map((s) =>
        s.session_id === session.session_id
          ? { ...s, status: "reviewing", review_error: null }
          : s
      ));
    } catch (err) {
      toast.error("重新生成失败: " + (err?.message || "未知错误"));
    } finally {
      setRetrying((prev) => {
        const next = { ...prev };
        delete next[session.session_id];
        return next;
      });
    }
  };

  const handleDeleteRequest = (event, session) => {
    event.stopPropagation();
    setPendingDelete(session);
  };

  const handleDeleteConfirm = async () => {
    if (!pendingDelete || isDeleting) return;

    setIsDeleting(true);

    try {
      await deleteSession(pendingDelete.session_id);
      setSessions((prev) => prev.filter((item) => item.session_id !== pendingDelete.session_id));
      setTotal((prev) => Math.max(0, prev - 1));
      setPendingDelete(null);
      toast.success("已删除记录");
    } catch (error) {
      toast.error("删除失败: " + (error?.message || "未知错误"));
    } finally {
      setIsDeleting(false);
    }
  };

  if (loading) {
    return (
      <PageContainer size="wide" className="space-y-3">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-5 w-72" />
        <Skeleton className="h-12 w-full rounded-xl" />
        {[...Array(5)].map((_, index) => (
          <Skeleton key={index} className="h-20 w-full rounded-xl" />
        ))}
      </PageContainer>
    );
  }

  const hasFilters = modeFilter !== "all" || topicFilter !== "all";
  const showTopicFilter = (modeFilter === "all" || modeFilter === "topic_drill") && topics.length > 0;

  return (
    <TooltipProvider delayDuration={0}>
      <PageContainer size="wide">
        <PageHeader
          icon={<Clock size={21} />}
          title="历史记录"
          description="回看历史训练、备面与复盘记录。"
        />

        <div className="mt-5 flex flex-wrap items-center gap-2">
          <div role="group" aria-label="模式筛选" className="flex flex-wrap gap-1">
            {FILTER_OPTIONS.map((option) => (
              <Button
                key={option.key}
                variant="ghost"
                size="sm"
                aria-pressed={modeFilter === option.key}
                className="rounded-full aria-pressed:bg-primary/10 aria-pressed:text-text aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-primary/30"
                onClick={() => handleModeChange(option.key)}
              >
                {option.label}
              </Button>
            ))}
          </div>
          {showTopicFilter && (
            <select
              aria-label="领域筛选"
              className="h-8 max-w-full rounded-lg border border-border bg-card px-2 text-[13px] text-text"
              value={topicFilter}
              onChange={(event) => handleTopicChange(event.target.value)}
            >
              <option value="all">全部领域</option>
              {topics.map((topic) => (
                <option key={topic} value={topic}>{topic}</option>
              ))}
            </select>
          )}
          {hasFilters && (
            <Button
              variant="ghost"
              size="sm"
              className="rounded-lg"
              onClick={() => {
                setModeFilter("all");
                setTopicFilter("all");
              }}
            >
              清空筛选
            </Button>
          )}
          <span role="status" className="ml-auto inline-flex items-center gap-1.5 text-xs tabular-nums text-dim">
            {isRefreshing ? (
              <><LoaderCircle size={14} className="animate-spin" /> 更新中</>
            ) : (
              `显示 ${sessions.length} / ${total}`
            )}
          </span>
        </div>

        {sessions.length === 0 ? (
          <Card className="mt-4">
            <CardContent className="px-6 py-14">
              <div className="mx-auto flex max-w-md flex-col items-center text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  {hasFilters ? <Filter size={22} /> : <CalendarDays size={22} />}
                </div>
                <div className="mt-4 text-base font-semibold text-text">
                  {hasFilters ? "没有匹配的记录" : "还没有历史记录"}
                </div>
                <p className="mt-2 text-sm leading-6 text-dim">
                  {hasFilters
                    ? "调整模式或领域筛选后，再试一次。"
                    : "完成训练后，你可以在这里查看评分和复盘。"}
                </p>
                {!hasFilters && (
                  <Button variant="gradient" className="mt-5" onClick={() => navigate("/topic-drill")}>
                    去开始训练
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        ) : (
          <>
            <div
              aria-busy={isRefreshing}
              className={cn(
                "mt-3 flex flex-col gap-2 transition-opacity duration-150",
                isRefreshing && "opacity-70"
              )}
            >
              {sessions.map((session) => (
                <HistoryRow
                  key={session.session_id}
                  session={session}
                  onOpen={() => openSession(session)}
                  onDelete={handleDeleteRequest}
                  onRetry={handleRetryReview}
                  retrying={!!retrying[session.session_id]}
                />
              ))}
            </div>

            {sessions.length < total && (
              <Button
                variant="outline"
                className="mt-3 w-full py-3"
                onClick={() => runHistoryQuery({ offset: sessions.length, reset: false })}
                disabled={loadingMore}
              >
                {loadingMore ? "加载中..." : `加载更多 (${sessions.length}/${total})`}
              </Button>
            )}
          </>
        )}

        <ConfirmDialog
          open={Boolean(pendingDelete)}
          onOpenChange={(open) => { if (!open) setPendingDelete(null); }}
          title="删除这条记录？"
          description={pendingDelete && `将删除 ${pendingDelete.created_at?.slice(0, 10) || "日期未知"} 的「${sessionTitle(pendingDelete)}」记录，删除后无法恢复。`}
          confirmLabel="确认删除"
          destructive
          busy={isDeleting}
          onConfirm={handleDeleteConfirm}
        />
      </PageContainer>
    </TooltipProvider>
  );
}

function sessionTitle(session) {
  return session.meta?.position || session.topic || "综合";
}

function HistoryRow({ session, onOpen, onDelete, onRetry, retrying }) {
  const badge = MODE_BADGES[session.mode] || MODE_BADGES.resume;
  const title = sessionTitle(session);
  const subtitle = session.meta?.company || "";
  const createdDate = session.created_at?.slice(0, 10);
  const compactSessionId = formatSessionId(session.session_id);
  const status = session.status || "reviewed";
  // 复盘成功但画像提取失败的场次也允许补跑(后端 regenerate 端点对这种场次放行)
  const extractFailed = Boolean(session.meta?.profile_extract_failed);
  const canRetry = status === "review_failed" || extractFailed;

  return (
    <Card
      role="button"
      tabIndex={0}
      className="group cursor-pointer rounded-xl transition-colors hover:border-primary/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2"
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      <CardContent className="px-4 py-3.5 md:px-5 md:py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={badge.variant}>{badge.text}</Badge>
              <StatusBadge status={status} />
              <div className="min-w-0 basis-full truncate text-[15px] sm:flex-1 font-semibold text-text">{title}</div>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-2">
              {session.topic && (
                <TopicBadge topic={session.topic} mode={session.mode} />
              )}
              <ScorePill score={session.avg_score} />
              {createdDate && (
                <div className="inline-flex items-center gap-1.5 text-[13px] text-dim tabular-nums">
                  <CalendarDays size={13} />
                  {createdDate}
                </div>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    className="inline-flex items-center gap-1 text-[12px] text-dim/70"
                    title={session.session_id}
                  >
                    <Hash size={11} />
                    {compactSessionId}
                  </span>
                </TooltipTrigger>
                <TooltipContent>{session.session_id}</TooltipContent>
              </Tooltip>
              {subtitle && (
                <span className="min-w-0 basis-full truncate text-[13px] text-dim md:basis-auto md:max-w-[420px]">
                  {subtitle}
                </span>
              )}
            </div>

            {status === "review_failed" && session.review_error && (
              <div className="mt-2 text-[12px] leading-5 text-red/80">
                {session.review_error}
              </div>
            )}

            {status !== "review_failed" && extractFailed && (
              <div className="mt-2 text-[12px] leading-5 text-orange/90">
                复盘已保存，但画像或记忆同步未完成——点右侧“重试同步”可补跑未完成步骤。
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1 self-center">
            {canRetry && (
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-primary transition-colors hover:bg-primary/10 disabled:opacity-60"
                title={extractFailed ? "重试画像与记忆同步" : "重新生成复盘"}
                onClick={(event) => onRetry(event, session)}
                disabled={retrying}
              >
                <RotateCw size={13} className={retrying ? "animate-spin" : ""} />
                {retrying ? "重试中" : extractFailed ? "重试同步" : "重新生成"}
              </button>
            )}
            <button
              type="button"
              className="rounded-lg p-2 text-dim opacity-75 transition-colors hover:bg-red/8 hover:text-red hover:opacity-100"
              title="删除"
              aria-label="删除这条历史记录"
              onClick={(event) => onDelete(event, session)}
            >
              <Trash2 size={14} />
            </button>
            <div className="rounded-full bg-primary/8 p-1 text-primary transition-all group-hover:translate-x-0.5 group-hover:bg-primary/12">
              <ChevronRight size={18} />
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function StatusBadge({ status }) {
  const meta = STATUS_META[status] || STATUS_META.reviewed;
  const Icon = meta.icon;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
        STATUS_TONE_STYLE[meta.tone],
      )}
    >
      <Icon size={11} className={meta.spin ? "animate-spin" : ""} />
      {meta.label}
    </span>
  );
}

function TopicBadge({ topic, mode }) {
  return (
    <Badge
      variant="outline"
      className={cn(
        "rounded-full px-2.5 py-1 text-[12px] font-medium",
        mode === "topic_drill"
          ? "border-green/20 bg-green/15 text-green"
          : "border-primary/20 bg-primary/10 text-primary"
      )}
    >
      {topic}
    </Badge>
  );
}

function formatSessionId(sessionId) {
  if (!sessionId) return "#--";
  if (sessionId.length <= 10) return `#${sessionId}`;
  return `#${sessionId.slice(0, 4)}...${sessionId.slice(-4)}`;
}
