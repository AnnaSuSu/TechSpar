import type { Ref } from "react";
import { useNavigate } from "react-router-dom";
import { Card, CardContent } from "@/components/ui/card";
import GraphSummaryPanel from "./GraphSummaryPanel";
import NodeDetailPanel from "./NodeDetailPanel";
import type { GraphInsights, GraphNode } from "./types";

interface GraphSidebarProps {
  detailsColumnRef: Ref<HTMLDivElement>;
  selectedNode: GraphNode | null;
  relatedNodes: GraphNode[];
  zoomLevel: number;
  graphInsights: GraphInsights;
  onClear: () => void;
}

export default function GraphSidebar({
  detailsColumnRef, selectedNode, relatedNodes, zoomLevel, graphInsights, onClear,
}: GraphSidebarProps) {
  const navigate = useNavigate();

  return (
    <Card ref={detailsColumnRef}>
      <CardContent className="p-5">
        <h2 className="text-base font-semibold text-text">{selectedNode ? "节点详情" : "图谱摘要"}</h2>
        {selectedNode ? (
          <>
            <p className="mt-1 text-sm text-dim">点击空白处可取消选中。</p>
            <NodeDetailPanel
              node={selectedNode}
              relatedNodes={relatedNodes}
              zoomLevel={zoomLevel}
              onOpenReview={() => selectedNode.session_id && navigate(`/review/${selectedNode.session_id}`)}
              onClear={onClear}
            />
          </>
        ) : (
          <GraphSummaryPanel graphInsights={graphInsights} />
        )}
      </CardContent>
    </Card>
  );
}
