import { getTopicIcon } from "../utils/topicIcons";
import { cn } from "@/lib/utils";
import { CheckCircle2 } from "lucide-react";

export default function TopicCard({ name, icon, onClick, selected }) {
  return (
    <div
      onClick={onClick}
      className={cn(
        "group flex items-center gap-4 md:gap-5 p-4 md:px-6 md:py-5 rounded-xl cursor-pointer transition-colors duration-300 text-left border",
        selected
          ? "border-primary bg-primary/[0.04]"
          : "border-border/80 bg-card/60 hover:border-primary/40 hover:bg-card"
      )}
    >
      <div className={cn(
        "w-12 h-12 md:w-14 md:h-14 flex flex-shrink-0 items-center justify-center rounded-xl transition-colors duration-300 border",
        selected
          ? "bg-primary text-primary-foreground border-primary"
          : "bg-background border-border/80 text-dim group-hover:text-primary group-hover:bg-primary/10 group-hover:border-primary/30"
      )}>
        {getTopicIcon(icon, selected ? 26 : 24)}
      </div>

      <div className="min-w-0 flex-1">
        <div className={cn(
          "text-[14px] md:text-[15px] font-extrabold leading-snug line-clamp-2 transition-colors duration-300 tracking-tight",
          selected ? "text-primary" : "text-text group-hover:text-primary/95"
        )}>
          {name}
        </div>
      </div>

      {selected ? (
        <CheckCircle2 size={22} className="shrink-0 ml-2 text-primary" />
      ) : (
        <div className="w-1.5 h-1.5 rounded-full bg-border group-hover:bg-primary/40 transition-colors shrink-0 ml-2" />
      )}
    </div>
  );
}
