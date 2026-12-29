import ScorePill from "@/components/ScorePill";
import { Badge } from "@/components/ui/badge";
import type { GraphInsights } from "./types";

export default function GraphSummaryPanel({ graphInsights }: { graphInsights: GraphInsights }) {
  return (
    <div className="mt-4 space-y-4">
      <dl className="grid grid-cols-3 gap-2 text-xs font-medium text-dim">
        <div>
          <dt>平均得分</dt>
          <dd className="mt-1"><ScorePill score={graphInsights.avgScore} emptyLabel="—" /></dd>
        </div>
        <div>
          <dt>待补题数</dt>
          <dd className="mt-1 text-base font-semibold tabular-nums text-red">{graphInsights.weakCount}</dd>
        </div>
        <div>
          <dt>稳定题数</dt>
          <dd className="mt-1 text-base font-semibold tabular-nums text-green">{graphInsights.stableCount}</dd>
        </div>
      </dl>
      <div className="border-t border-border pt-4">
        <h3 className="text-sm font-semibold text-text">高频考点</h3>
        <div className="mt-3 space-y-2">
          {graphInsights.topAreas.length > 0 ? graphInsights.topAreas.map((item) => (
            <div key={item.label} className="flex items-center justify-between gap-3 text-sm">
              <span className="truncate text-text">{item.label}</span>
              <Badge variant="secondary">{item.count}</Badge>
            </div>
          )) : (
            <div className="text-sm text-dim">选择领域后，这里会显示节点最集中的考点。</div>
          )}
        </div>
      </div>
    </div>
  );
}
