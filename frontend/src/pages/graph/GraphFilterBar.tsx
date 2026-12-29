import type { TopicsResponse } from "@/api/topics";
import { getTopicIcon } from "@/utils/topicIcons";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { SCORE_FILTERS } from "./graphUtils";
import type { GraphFilters } from "./types";

interface GraphFilterBarProps {
  topics: TopicsResponse;
  selectedTopic: string | null;
  focusAreas: string[];
  filters: GraphFilters;
  onSelectTopic: (topic: string) => void;
  onFilterChange: (filters: GraphFilters) => void;
}

export default function GraphFilterBar({ topics, selectedTopic, focusAreas, filters, onSelectTopic, onFilterChange }: GraphFilterBarProps) {
  const topicEntries = Object.entries(topics);
  const { searchQuery, scoreFilter, areaFilter } = filters;

  return (
    <Card className="mt-4">
      <CardContent className="space-y-3 p-3 md:p-4">
        <div role="group" aria-label="领域切换" className="overflow-x-auto scrollbar-subtle">
          <div className="flex min-w-max gap-1 p-1">
            {topicEntries.map(([key, info]) => {
              const selected = selectedTopic === key;
              return (
                <Button
                  key={key}
                  variant={selected ? "secondary" : "ghost"}
                  size="sm"
                  aria-pressed={selected}
                  className="rounded-lg aria-pressed:bg-primary/10 aria-pressed:text-text"
                  onClick={() => onSelectTopic(key)}
                >
                  {getTopicIcon(info.icon, 14)}
                  {info.name}
                </Button>
              );
            })}
          </div>
        </div>

        <div className="grid min-w-0 items-center gap-2 lg:grid-cols-[minmax(0,1fr)_auto_minmax(160px,24%)]">
          <Input
            aria-label="搜索题目或考点"
            className="min-w-0"
            value={searchQuery}
            disabled={!selectedTopic}
            onChange={(event) => onFilterChange({ ...filters, searchQuery: event.target.value })}
            placeholder={selectedTopic ? "搜索题目或考点" : "先选择领域，再搜索题目"}
          />

          <div role="group" aria-label="得分筛选" className="flex flex-wrap gap-1">
            {SCORE_FILTERS.map((item) => (
              <Button
                key={item.key}
                variant={scoreFilter === item.key ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={scoreFilter === item.key}
                className="rounded-lg aria-pressed:bg-primary/10 aria-pressed:text-text"
                disabled={!selectedTopic}
                onClick={() => onFilterChange({ ...filters, scoreFilter: item.key })}
              >
                {item.label}
              </Button>
            ))}
          </div>

          <label className={cn(
            "flex h-9 min-w-0 items-center gap-2 rounded-lg border border-border px-3 text-sm focus-within:border-primary",
            !selectedTopic && "opacity-60"
          )}>
            <span className="shrink-0 text-dim">考点</span>
            <select
              className="w-0 min-w-0 flex-1 truncate bg-transparent text-right text-text outline-none"
              value={areaFilter}
              disabled={!selectedTopic}
              onChange={(event) => onFilterChange({ ...filters, areaFilter: event.target.value })}
            >
              <option value="all">全部</option>
              {focusAreas.map((area) => (
                <option key={area} value={area}>{area}</option>
              ))}
            </select>
          </label>
        </div>
      </CardContent>
    </Card>
  );
}
