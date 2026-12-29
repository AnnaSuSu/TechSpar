import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Brain, Building2, Clock, Loader2, Plus, Radio, Trash2 } from "lucide-react";

import { deleteCopilotPrep, listCopilotPreps } from "../../api/copilot";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import PageContainer from "@/components/PageContainer";
import PageHeader from "@/components/PageHeader";
import ConfirmDialog from "@/components/ConfirmDialog";
import EmptyState from "@/components/EmptyState";

import { formatTime } from "./shared";

export default function ListView({ onNew, onSelect }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await listCopilotPreps();
      setItems(data);
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    const hasRunning = items.some((item) => item.status === "running");
    if (!hasRunning) return;

    const id = setInterval(load, 2000);
    return () => clearInterval(id);
  }, [items, load]);

  const handleDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      await deleteCopilotPrep(pendingDelete);
      setItems((prev) => prev.filter((item) => item.prep_id !== pendingDelete));
      setPendingDelete(null);
    } catch (error) {
      toast.error("删除失败：" + (error.message || "请稍后重试"));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <PageContainer size="wide">
      <PageHeader
        className="mb-6"
        icon={<Brain size={21} />}
        title="面试 Copilot"
        description="提前分析岗位要求和面试官可能的提问，面试时获取实时回答建议。"
        actions={(
          <Button onClick={onNew}>
            <Plus size={18} /> 新建面试准备
          </Button>
        )}
      />

      {loading ? (
        <div className="flex items-center justify-center py-20 text-dim">
          <Loader2 size={20} className="animate-spin mr-2" /> 加载中...
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Brain size={20} />}
          title="还没有面试准备"
          description="点击「新建面试准备」，填写 JD 和目标公司，Copilot 会为你分析面试官的提问策略。"
          action={(
            <Button onClick={onNew}>
              <Plus size={16} /> 新建面试准备
            </Button>
          )}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {items.map((item) => (
            <Card
              key={item.prep_id}
              className="group relative transition-colors hover:border-primary/30"
            >
              <CardContent className="p-5">
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <Building2 size={16} className="text-primary shrink-0" />
                    <button
                      type="button"
                      className="truncate text-left font-semibold after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-primary"
                      onClick={() => onSelect(item.prep_id)}
                    >
                      {item.company || item.position || "未命名"}
                    </button>
                  </div>
                  <Badge
                    variant={
                      item.status === "done"
                        ? "success"
                        : item.status === "running"
                          ? "blue"
                          : "destructive"
                    }
                    className="text-xs shrink-0"
                  >
                    {item.status === "done" ? "已就绪" : item.status === "running" ? "准备中" : "失败"}
                  </Badge>
                </div>

                {item.position && item.company && (
                  <div className="text-sm text-dim mb-2">{item.position}</div>
                )}

                {item.jd_excerpt && (
                  <div className="text-[13px] text-dim leading-5 line-clamp-2 mb-3">
                    {item.jd_excerpt}...
                  </div>
                )}

                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs text-dim">
                    <Clock size={12} />
                    {formatTime(item.created_at)}
                  </div>
                  <div className="flex items-center gap-1">
                    {item.status === "done" && (
                      <Badge variant="outline" className="text-xs group-hover:border-primary/30 group-hover:text-primary transition-colors">
                        <Radio size={10} className="mr-1" /> 可开始面试
                      </Badge>
                    )}
                    {item.status === "running" && (
                      <span className="text-xs text-blue-700 dark:text-blue-300 flex items-center gap-1">
                        <Loader2 size={12} className="animate-spin" /> {item.progress}
                      </span>
                    )}
                    <button
                      type="button"
                      aria-label="删除面试准备"
                      onClick={() => setPendingDelete(item.prep_id)}
                      className="relative ml-2 rounded-lg p-2 text-dim hover:text-red hover:bg-red/10 transition-colors"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => { if (!open) setPendingDelete(null); }}
        title="删除面试准备？"
        description="删除这份准备及其所有实战记录？已生成的复盘、对话副本和长期画像会保留。"
        confirmLabel="确认删除"
        destructive
        busy={deleting}
        onConfirm={handleDelete}
      />
    </PageContainer>
  );
}
