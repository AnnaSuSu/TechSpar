import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  Brain,
  BriefcaseBusiness,
  Check,
  ChevronDown,
  Clock3,
  Copy,
  Download,
  FileText,
  Globe,
  Mic,
  Monitor,
  Pause,
  Play,
  Repeat,
  ShieldAlert,
  Terminal,
  TrendingUp,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import useScrollReveal from "@/hooks/useScrollReveal";
import useTheme from "@/hooks/useTheme";
import { cn } from "@/lib/utils";
import { frontendExtension } from "@cloud-extension";
import "./Landing.css";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import Logo from "../components/Logo";
import GitHubStar from "../components/GitHubStar";
import AfdianIcon from "../components/AfdianIcon";
import heroArt from "../assets/hero-art.jpg";
import heroIntro from "../assets/hero-intro.mp4";
import storyRemember from "../assets/story-remember.jpg";
import storyAdapt from "../assets/story-adapt.jpg";
import storyCompanion from "../assets/story-companion.jpg";
import momentDrill from "../assets/moment-01-drill.jpg";
import momentResume from "../assets/moment-02-resume.jpg";
import momentJd from "../assets/moment-03-jd.jpg";
import momentCopilot from "../assets/moment-04-copilot.jpg";
import momentReview from "../assets/moment-05-review.jpg";
import ctaFigure from "../assets/cta-figure.jpg";

/** 赞助页。托管版的服务器与模型推理费用由此支撑。 */
const SPONSOR_URL = "https://ifdian.net/a/techspar";
const REPO_URL = "https://github.com/AnnaSuSu/TechSpar";
const RELEASES_URL = "https://github.com/AnnaSuSu/TechSpar/releases";

const LOOP_MODULES = [
  {
    key: "drill",
    step: "01",
    icon: BookOpen,
    title: "专项训练",
    headline: "集中补薄弱点",
    desc: "围绕单一主题持续训练，系统会根据历史表现动态调题，而不是重新随机出题。",
    reads: ["主题掌握度", "历史错因", "最近训练"],
    preview: [
      { label: "系统", tone: "text-primary", text: "发现你在 RAG 评估链路上连续失分。" },
      { label: "下一轮", tone: "text-green", text: "追问 recall、precision 和离线评估设计。" },
      { label: "结果", tone: "text-orange", text: "把新弱点和掌握度变化写回画像。" },
    ],
    writeback: ["掌握度", "错因", "薄弱点"],
    chipClass: "bg-primary/10 text-primary",
    iconClass: "bg-primary/12 text-primary",
    borderClass: "border-primary/20",
    accentBorder: "border-primary/20",
    accentBg: "bg-primary/10",
    accentText: "text-primary",
    previewClass: "border-primary/15 bg-primary/[0.05]",
    nodeClass: "absolute z-20 left-[3%] top-[14%] w-[164px]",
  },
  {
    key: "resume",
    step: "02",
    icon: FileText,
    title: "简历面试",
    headline: "围绕真实经历深挖",
    desc: "从自我介绍到项目深挖，系统会记录你的表达短板、技术深度缺口和叙事方式。",
    reads: ["简历内容", "历史表达问题", "项目上下文"],
    preview: [
      { label: "面试官", tone: "text-green", text: "你在项目里具体负责了哪一段？" },
      { label: "风险", tone: "text-primary", text: "如果回答失焦，系统会标记项目表达不清。" },
      { label: "写回", tone: "text-orange", text: "沉淀技术深度缺口和沟通观察。" },
    ],
    writeback: ["项目表达", "技术深度", "沟通观察"],
    chipClass: "bg-green/10 text-green",
    iconClass: "bg-green/12 text-green",
    borderClass: "border-green/20",
    accentBorder: "border-green/20",
    accentBg: "bg-green/10",
    accentText: "text-green",
    previewClass: "border-green/15 bg-green/[0.05]",
    nodeClass: "absolute z-20 left-1/2 top-[2%] w-[164px] -translate-x-1/2",
  },
  {
    key: "job-prep",
    step: "03",
    icon: BriefcaseBusiness,
    title: "JD 备面",
    headline: "按岗位重新聚焦",
    desc: "输入 JD 后，系统会重新拆解岗位要求，结合简历与画像生成高概率追问和风险点。",
    reads: ["岗位 JD", "简历经历", "长期画像"],
    preview: [
      { label: "JD", tone: "text-blue-400", text: "重点在系统设计、性能优化和跨团队协作。" },
      { label: "系统", tone: "text-primary", text: "生成 HR 提问策略树和岗位高危路径。" },
      { label: "写回", tone: "text-orange", text: "记录优先补强项与岗位匹配风险。" },
    ],
    writeback: ["岗位风险", "优先补强项", "HR 策略树"],
    chipClass: "bg-blue-500/10 text-blue-400",
    iconClass: "bg-blue-500/12 text-blue-400",
    borderClass: "border-blue-500/20",
    accentBorder: "border-blue-500/20",
    accentBg: "bg-blue-500/10",
    accentText: "text-blue-400",
    previewClass: "border-blue-500/15 bg-blue-500/[0.05]",
    nodeClass: "absolute z-20 right-[3%] top-[14%] w-[164px]",
  },
  {
    key: "copilot",
    step: "04",
    icon: Brain,
    title: "实时 Copilot",
    headline: "实战中预测追问",
    desc: "把之前所有准备直接带进真实面试现场，实时预测追问方向并提醒你的高危薄弱点。",
    reads: ["实时对话", "JD 策略树", "高危弱点"],
    preview: [
      { label: "面试官", tone: "text-teal", text: "如果线上流量翻倍，你会先动哪一层？" },
      { label: "预测", tone: "text-primary", text: "大概率追问容量、缓存和降级策略。" },
      { label: "建议", tone: "text-green", text: "先给容量判断，再补监控指标和回滚方案。" },
    ],
    writeback: ["追问路径", "风险模式", "回答偏差"],
    chipClass: "bg-teal/10 text-teal",
    iconClass: "bg-teal/12 text-teal",
    borderClass: "border-teal/25",
    accentBorder: "border-teal/20",
    accentBg: "bg-teal/10",
    accentText: "text-teal",
    previewClass: "border-teal/15 bg-teal/[0.06]",
    nodeClass: "absolute z-20 right-[4%] bottom-[16%] w-[176px]",
    highlight: true,
  },
  {
    key: "recording",
    step: "05",
    icon: Mic,
    title: "录音复盘",
    headline: "把实战失误写回系统",
    desc: "真实面试后的录音、转写和逐题复盘会反哺画像，让下一轮训练更贴近真实失分点。",
    reads: ["真实录音", "转写文本", "历史表现"],
    preview: [
      { label: "录音", tone: "text-orange", text: "自动转写并拆成结构化 Q&A。" },
      { label: "系统", tone: "text-primary", text: "定位表达问题、内容缺口和失误模式。" },
      { label: "写回", tone: "text-green", text: "把复盘结果反哺到下一轮训练和 Copilot。" },
    ],
    writeback: ["失误模式", "表达问题", "改进建议"],
    chipClass: "bg-orange/10 text-orange",
    iconClass: "bg-orange/12 text-orange",
    borderClass: "border-orange/20",
    accentBorder: "border-orange/20",
    accentBg: "bg-orange/10",
    accentText: "text-orange",
    previewClass: "border-orange/15 bg-orange/[0.05]",
    nodeClass: "absolute z-20 left-[6%] bottom-[8%] w-[168px]",
  },
];

const STORY_WORDS = [
  {
    key: "remember",
    word: "练完不忘",
    desc: "每一轮的得分、弱点和表达习惯，都会写回同一套长期记忆，不会随会话结束蒸发。",
    img: storyRemember,
  },
  {
    key: "adapt",
    word: "越练越懂",
    desc: "下一轮开始前，系统先读画像再决定问什么、提醒什么——是延续训练，不是重新开始。",
    img: storyAdapt,
  },
  {
    key: "companion",
    word: "实战陪跑",
    desc: "真实面试里，Copilot 沿着你的高危路径预测下一步追问，把准备一路带进实战。",
    img: storyCompanion,
  },
];

const MEMORY_LAYERS = [
  {
    icon: FileText,
    title: "Session Context",
    subtitle: "当前场景",
    desc: "简历、JD、最近训练记录和本轮对话上下文，决定系统这次如何理解你的面试场景。",
  },
  {
    icon: BarChart3,
    title: "Topic Mastery",
    subtitle: "主题掌握度",
    desc: "每个领域都持续记录掌握度、遗漏点、练习轨迹和复习优先级，避免下一轮又从零开始。",
  },
  {
    icon: Brain,
    title: "Global Profile",
    subtitle: "长期画像",
    desc: "跨场景沉淀你的强项、弱项、项目表达习惯、思维模式和常见高危路径。",
  },
];

const STAGE_ACTS = [
  {
    key: "profile",
    index: "01",
    tab: "长期能力画像",
    scene: momentDrill,
    titlePrefix: "把每次失分沉淀成",
    titleAccent: "可追踪的能力画像",
    summary: "专项训练、简历面试与录音复盘里的错因、掌握度与复习周期，自动汇入同一处。",
  },
  {
    key: "copilot",
    index: "02",
    tab: "实时 Copilot",
    scene: momentCopilot,
    titlePrefix: "带全套准备进场，",
    titleAccent: "提前半步预测追问",
    summary: "桌面端分离采集面试官与你的语音，沿高危路径实时给出追问预测与回答骨架。",
  },
  {
    key: "job-prep",
    index: "03",
    tab: "JD 作战图",
    scene: momentJd,
    titlePrefix: "岗位、简历与弱点",
    titleAccent: "对齐同一张作战图",
    summary: "输入目标 JD 直接标出高危考点、优先拿来讲的经历，以及面试前最该补齐的短板。",
  },
];

const FRAGMENTED_HABITS = [
  { title: "每次换新对话，都要重讲简历和项目背景", status: "上下文清零" },
  { title: "练过的薄弱考点，隔几周在真面试里再次踩坑", status: "原路复发" },
  { title: "背完八股模板，被追问线上权衡就逻辑散架", status: "表达失焦" },
  { title: "对着 JD 反复猜题，还是摸不准高危追问路径", status: "重点错位" },
  { title: "真面试结束后，只剩一句模糊的「没发挥好」", status: "经验流失" },
];

const MEMORY_RECEIPT_ITEMS = [
  { topic: "RAG 召回与重排评估", source: "专项训练", delta: "掌握度 +14", tone: "text-primary" },
  { topic: "订单削峰项目深挖", source: "简历面试", delta: "标记 1 处失焦", tone: "text-green" },
  { topic: "热点 key 缓存击穿", source: "实时 Copilot", delta: "预警命中", tone: "text-teal" },
  { topic: "分布式事务最终对账", source: "录音复盘", delta: "写入新错因", tone: "text-orange" },
  { topic: "Go 调度与 GC 调优", source: "专项训练", delta: "86/100 稳固", tone: "text-green" },
  { topic: "高并发 SLA 容量估算", source: "表达习惯", delta: "失误 4→2 次", tone: "text-primary" },
  { topic: "MySQL 隔离级别排障", source: "JD 备面", delta: "锁定 3 道高危", tone: "text-blue-400" },
  { topic: "SM-2 遗忘曲线调度", source: "到期复习", delta: "3 项已闭环", tone: "text-teal" },
];

const landingOverrides = frontendExtension.landing;

const START_MODES = [
  {
    key: "web",
    step: "01",
    icon: Globe,
    tag: "浏览器即开即用",
    title: "Web 在线体验",
    desc: "覆盖专项训练、简历面试、JD 备面、录音复盘、能力画像与模板简历编辑。配置自己的模型 API Key 即可开练。",
    highlights: ["专项训练", "简历面试", "JD 备面", "录音复盘"],
    actionLabel: "进入在线体验",
    internalTo: "/login",
  },
  {
    key: "desktop",
    step: "02",
    icon: Monitor,
    tag: "macOS / Windows",
    title: "Electron 桌面客户端",
    desc: "内置本地后端与双路音频采集（麦克风 + 系统会议音频），用于开启完整的实时面试 Copilot 与声纹区分。",
    highlights: ["系统音频 + 麦克风", "声纹区分", "实时追问预测"],
    actionLabel: "下载桌面安装包",
    href: RELEASES_URL,
  },
  {
    key: "self-host",
    step: "03",
    icon: Terminal,
    tag: "Docker / Bun 开源",
    title: "自行部署与数据掌控",
    desc: "前后端完整开源，一条 Docker Compose 命令即可跑在自己机器上；所有训练数据支持随时归档导出与迁移。",
    highlights: ["Docker Compose", "自有 API Key", "归档导出"],
    actionLabel: "查看 GitHub 源码",
    href: REPO_URL,
  },
].map((mode) => {
  const override = landingOverrides?.startModes?.find((item) => item.key === mode.key);
  return override ? { ...mode, ...override } : mode;
});

const revealStyle = (delay) => ({ "--reveal-delay": `${delay}s` });

export default function Landing() {
  const navigate = useNavigate();
  const heroVideoRef = useRef(null);
  const [heroVideoDone, setHeroVideoDone] = useState(false);
  const [heroVideoReady, setHeroVideoReady] = useState(false);
  const [showHeroVideo] = useState(
    () => !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );

  // React 19 预渲染阶段可能先于 DOM 挂载触发缓存视频的 loadeddata/canplay，
  // 挂载后需主动核验 readyState 并显式触发静音播放，确保冷热缓存均可正常淡入。
  useEffect(() => {
    if (!showHeroVideo) return;
    const el = heroVideoRef.current;
    if (!el) return;
    el.defaultMuted = true;
    el.muted = true;
    let rafId = 0;
    const markReady = () => setHeroVideoReady(true);
    const markDone = () => setHeroVideoDone(true);
    if (el.ended) {
      rafId = requestAnimationFrame(markDone);
      return () => cancelAnimationFrame(rafId);
    }
    if (el.readyState >= 2) {
      rafId = requestAnimationFrame(markReady);
    }
    el.addEventListener("loadeddata", markReady);
    el.addEventListener("canplay", markReady);
    el.addEventListener("playing", markReady);
    const playPromise = el.play?.();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(markDone);
    }
    return () => {
      cancelAnimationFrame(rafId);
      el.removeEventListener("loadeddata", markReady);
      el.removeEventListener("canplay", markReady);
      el.removeEventListener("playing", markReady);
    };
  }, [showHeroVideo]);

  // 落地页固定深色，离开时恢复用户在应用内的主题偏好。
  const { lockDark } = useTheme();
  useEffect(() => lockDark(), [lockDark]);

  const [headerScrolled, setHeaderScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setHeaderScrolled(window.scrollY > 80);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const loopRef = useScrollReveal();
  const startRef = useScrollReveal();
  const closingRef = useScrollReveal();

  const scrollTo = (id) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="landing-motion min-h-screen bg-bg text-text">
      <div className="grain-overlay" aria-hidden="true" />

      <header
        className={cn(
          "sticky top-0 z-40 border-b transition-colors duration-300",
          headerScrolled
            ? "border-border/35 bg-bg/75 backdrop-blur-md"
            : "border-transparent bg-transparent",
        )}
      >
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6 md:px-10">
          <div className="flex min-w-0 items-center gap-2.5">
            <Logo className="h-8 w-8 shrink-0 rounded-lg drop-shadow-sm" />
            <div className="min-w-0">
              <div className="text-lg font-display font-bold leading-none">TechSpar</div>
              <div className="mt-1 hidden whitespace-nowrap text-[10px] uppercase tracking-[0.22em] text-dim sm:block">
                From Practice To Real Interview
              </div>
            </div>
          </div>

          <nav aria-label="页面导航" className="hidden items-center gap-7 text-sm text-dim md:flex">
            <button type="button" onClick={() => scrollTo("loop")} className="transition-colors hover:text-text">
              面试闭环
            </button>
            <button type="button" onClick={() => scrollTo("preview")} className="transition-colors hover:text-text">
              工作台
            </button>
            <button type="button" onClick={() => scrollTo("start")} className="transition-colors hover:text-text">
              使用方式
            </button>
          </nav>

          <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
            <GitHubStar />
            <a
              href={SPONSOR_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="在爱发电赞助 TechSpar"
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card/75 px-3 py-1.5 text-sm font-medium text-text backdrop-blur-sm transition-colors hover:border-primary/40 hover:bg-card"
            >
              <AfdianIcon size={14} className="text-primary" />
              <span className="hidden sm:inline">{landingOverrides?.sponsorLabel || "赞助"}</span>
            </a>
            <Button variant="outline" size="sm" onClick={() => navigate("/login")}>
              登录
            </Button>
          </div>
        </div>
      </header>

      <main className="relative z-10">
        <section className="relative -mt-[72px] flex min-h-screen flex-col overflow-hidden border-b border-border/60">
          <div className="absolute inset-0 bg-bg">
            {/* 静帧始终垫底，确保首屏弱网、冷缓存或浏览器拦截自动播放时绝不黑屏 */}
            <img
              src={heroArt}
              alt=""
              className="h-full w-full object-cover object-[50%_22%]"
            />
            {showHeroVideo && (
              <video
                ref={heroVideoRef}
                src={heroIntro}
                className={cn(
                  "absolute inset-0 h-full w-full object-cover object-[50%_28%] transition-opacity duration-700",
                  heroVideoReady && !heroVideoDone ? "opacity-100" : "opacity-0"
                )}
                poster={heroArt}
                autoPlay
                muted
                playsInline
                preload="auto"
                onCanPlay={() => setHeroVideoReady(true)}
                onLoadedData={() => setHeroVideoReady(true)}
                onPlaying={() => setHeroVideoReady(true)}
                onEnded={() => setHeroVideoDone(true)}
                onError={() => setHeroVideoDone(true)}
              />
            )}
            <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(9,9,11,0.12)_0%,rgba(9,9,11,0.06)_48%,rgba(9,9,11,0.48)_100%)]" />
            <div className="absolute inset-0 bg-[linear-gradient(to_top,#09090b_0%,rgba(9,9,11,0.88)_22%,rgba(9,9,11,0.36)_42%,rgba(9,9,11,0.04)_66%,rgba(9,9,11,0.52)_100%)]" />
          </div>

          <div className="relative z-10 mx-auto flex max-w-4xl flex-1 flex-col items-center justify-end px-6 pt-[72px] pb-7 text-center md:pb-9">
            <h1 className="text-4xl font-serif font-bold leading-tight tracking-normal drop-shadow-[0_4px_24px_rgba(0,0,0,0.65)] md:text-5xl lg:text-6xl md:leading-[1.14] animate-fade-in-up">
              把技术面试做成
              <span className="hero-gradient-text mt-2 block bg-gradient-to-r from-ai-glow via-primary to-orange bg-clip-text text-transparent">
                一条持续进化的闭环
              </span>
            </h1>

            <p className="mt-5 max-w-xl text-base leading-8 tracking-[0.04em] text-dim md:text-lg animate-fade-in-up [animation-delay:0.1s]">
              训练、实战和复盘共用一套长期记忆，<span className="font-medium text-text">越练越懂你</span>。
            </p>

            <div className="mt-7 flex flex-col items-center gap-4 sm:flex-row animate-fade-in-up [animation-delay:0.2s]">
              <Button variant="gradient" size="lg" onClick={() => navigate("/login")}>
                {landingOverrides?.heroCtaLabel || "在线体验"}
                <ArrowRight size={16} />
              </Button>
              <button
                type="button"
                onClick={() => scrollTo("loop")}
                className="inline-flex items-center gap-1.5 px-1 text-sm font-medium text-dim transition-colors hover:text-text"
              >
                看闭环怎么运转
                <ArrowRight size={14} />
              </button>
            </div>
          </div>

          <div className="relative z-10 flex justify-center pb-6 animate-fade-in [animation-delay:0.5s]">
            <button
              type="button"
              onClick={() => scrollTo("story")}
              className="flex flex-col items-center gap-1 text-xs tracking-[0.3em] text-dim transition-colors hover:text-text"
            >
              滑动继续
              <ChevronDown size={16} className="animate-bounce" />
            </button>
          </div>
        </section>

        <StoryScreens />

        <section id="loop" ref={loopRef} className="scroll-reveal px-6 pb-16 pt-4 md:px-10 md:pb-24">
          <div className="mx-auto max-w-7xl">
            <div className="reveal-item" style={revealStyle(0.04)}>
              <SectionHeading
                label="面试闭环"
                title="这套闭环怎么运转"
                desc="五个模块不是五个孤岛：每个模块的输入与输出都会写回同一套长期记忆，驱动下一轮训练、辅助和复盘。"
              />
            </div>

            <div className="reveal-item mt-10" style={revealStyle(0.12)}>
              <LoopVisual />
            </div>

            <div
              className="reveal-item mt-8 grid gap-6 border-t border-border/50 pt-8 md:grid-cols-3"
              style={revealStyle(0.2)}
            >
              {MEMORY_LAYERS.map((item) => {
                const Icon = item.icon;
                return (
                  <div key={item.title} className="flex items-start gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                      <Icon size={16} />
                    </div>
                    <div>
                      <div className="text-sm font-semibold">
                        {item.title}
                        <span className="ml-2 text-xs font-normal text-dim">{item.subtitle}</span>
                      </div>
                      <p className="mt-1.5 text-xs leading-6 text-dim">{item.desc}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        <ShowcaseStage />

        <MemoryReceiptContrast />

        <StartModesBento startRef={startRef} navigate={navigate} />

        <section
          ref={closingRef}
          className="scroll-reveal closing-band relative overflow-hidden border-t border-white/[0.08] px-6 py-20 md:px-10 md:py-24"
        >
          <div className="closing-glow" aria-hidden="true" />
          <div className="relative z-10 mx-auto grid max-w-7xl items-center gap-10 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:gap-12">
            <div className="text-center lg:text-left">
              <div className="reveal-item font-mono text-xs uppercase tracking-[0.24em] text-primary" style={revealStyle(0.02)}>
                Ready For The Next Round
              </div>
              <h2
                className="reveal-item mt-4 font-serif text-3xl font-bold leading-tight text-text md:text-5xl lg:text-[54px] lg:leading-[1.14]"
                style={revealStyle(0.06)}
              >
                把下一场面试，
                <span className="hero-gradient-text mt-2 block bg-gradient-to-r from-ai-glow via-primary to-orange bg-clip-text text-transparent">
                  变成有积累的训练
                </span>
              </h2>

              <div
                className="reveal-item closing-formula mt-8 inline-flex max-w-full items-center gap-2.5 rounded-xl border border-primary/25 bg-[#111116]/90 px-4 py-3 font-mono text-xs text-text shadow-[0_18px_50px_rgba(0,0,0,0.55)] backdrop-blur-md sm:px-5 sm:text-sm"
                style={revealStyle(0.11)}
              >
                <span className="text-primary" aria-hidden="true">&gt;</span>
                <code className="closing-formula-code truncate sm:overflow-visible">
                  简历 + 长期画像 + 真实复盘 = <strong className="font-semibold text-primary">下一轮精准追问</strong>
                </code>
              </div>

              <p
                className="reveal-item mx-auto mt-5 max-w-xl text-sm leading-7 text-dim md:text-base lg:mx-0"
                style={revealStyle(0.15)}
              >
                {landingOverrides?.closingDesc || "登录后配好模型 API Key 即可开练，或直接下载桌面客户端开启实时面试辅助。"}
              </p>

              <div
                className="reveal-item mt-9 flex flex-col items-center justify-center gap-3.5 sm:flex-row lg:justify-start"
                style={revealStyle(0.19)}
              >
                <Button variant="gradient" size="lg" className="rounded-full px-7 shadow-[0_12px_36px_rgba(245,158,11,0.28)]" onClick={() => navigate("/login")}>
                  {landingOverrides?.closingPrimaryLabel || "在线体验"}
                  <ArrowRight size={16} />
                </Button>
                <Button variant="outline" size="lg" className="rounded-full border-white/15 bg-white/[0.03] px-6 backdrop-blur-sm hover:border-primary/45" asChild>
                  <a href={RELEASES_URL} target="_blank" rel="noopener noreferrer">
                    <Download size={15} />
                    下载桌面端
                  </a>
                </Button>
              </div>
            </div>

            <div className="reveal-item relative mx-auto w-full max-w-[440px] lg:ml-auto lg:mr-0" style={revealStyle(0.14)}>
              <div className="closing-figure-aura" aria-hidden="true" />
              <div className="closing-figure-frame relative aspect-[4/5] w-full overflow-hidden">
                <img
                  src={ctaFigure}
                  alt=""
                  loading="lazy"
                  className="h-full w-full object-cover object-top"
                />
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="landing-footer relative overflow-hidden border-t border-border/60 bg-[#070709] px-6 pt-14 pb-28 md:px-10 md:pt-16 md:pb-40">
        <div className="relative z-10 mx-auto flex max-w-7xl flex-col justify-between gap-10 md:flex-row md:items-start">
          <div className="max-w-xs">
            <div className="flex items-center gap-2.5">
              <Logo className="h-7 w-7 shrink-0 rounded-lg" />
              <span className="text-base font-display font-bold text-text">TechSpar</span>
            </div>
            <p className="mt-3 text-xs leading-6 text-dim">
              从刷题到实战的技术面试陪练系统。开源可自部署，数据归你所有。
            </p>
          </div>

          <div className="grid grid-cols-2 gap-10 sm:grid-cols-3 sm:gap-14">
            <div className="flex flex-col items-start gap-2.5">
              <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-dim/70">导航</div>
              <button type="button" onClick={() => scrollTo("loop")} className="text-sm text-dim transition-colors hover:text-text">
                面试闭环
              </button>
              <button type="button" onClick={() => scrollTo("preview")} className="text-sm text-dim transition-colors hover:text-text">
                工作台
              </button>
              <button type="button" onClick={() => scrollTo("contrast")} className="text-sm text-dim transition-colors hover:text-text">
                记忆回流
              </button>
            </div>

            <div className="flex flex-col items-start gap-2.5">
              <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-dim/70">开始使用</div>
              <button type="button" onClick={() => navigate("/login")} className="text-sm text-dim transition-colors hover:text-text">
                {landingOverrides?.footerStartLabel || "在线体验"}
              </button>
              <a
                href={RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-dim transition-colors hover:text-text"
              >
                桌面端下载
              </a>
            </div>

            <div className="flex flex-col items-start gap-2.5">
              <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-dim/70">开源与支持</div>
              <a
                href={REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-dim transition-colors hover:text-text"
              >
                GitHub ↗
              </a>
              <a
                href={SPONSOR_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-dim transition-colors hover:text-text"
              >
                {landingOverrides?.footerSponsorLabel || "爱发电赞助"} ↗
              </a>
            </div>
          </div>
        </div>

        <div className="footer-watermark" aria-hidden="true">
          TechSpar
        </div>
      </footer>
    </div>
  );
}

/* ── 叙事大字屏：sticky 三屏，滚动驱动词组逐字浮现 ── */
function StoryScreens() {
  const containerRef = useRef(null);
  const [active, setActive] = useState(0);

  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const el = containerRef.current;
        if (!el) return;
        const total = el.offsetHeight - window.innerHeight;
        if (total <= 0) return;
        const progress = Math.min(Math.max(-el.getBoundingClientRect().top / total, 0), 0.999);
        setActive(Math.floor(progress * STORY_WORDS.length));
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  return (
    <section
      id="story"
      ref={containerRef}
      className="relative"
      style={{ height: `${STORY_WORDS.length * 100}vh` }}
    >
      <div className="sticky top-0 flex h-screen items-center justify-center overflow-hidden">
        {STORY_WORDS.map((item, index) => (
          <img
            key={item.key}
            src={item.img}
            alt=""
            loading="lazy"
            className={cn(
              "absolute inset-0 h-full w-full object-cover object-center transition-opacity duration-700",
              index === active ? "opacity-100" : "opacity-0"
            )}
          />
        ))}
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(9,9,11,0.5)_0%,rgba(9,9,11,0.35)_50%,rgba(9,9,11,0.8)_100%)]" />
        <div className="absolute inset-0 bg-gradient-to-b from-bg/70 via-transparent to-bg/70" />

        <div className="relative w-full px-6 text-center">
          <div className="text-sm font-medium text-primary">为什么 TechSpar 不只是一个题库？</div>

          <div className="relative mx-auto mt-6 h-64 w-full max-w-3xl md:h-72">
            {STORY_WORDS.map((item, index) => (
              <div
                key={item.key}
                className={cn("story-word absolute inset-x-0 top-6", index === active && "active")}
                aria-hidden={index !== active}
              >
                <div className="font-serif text-6xl font-bold tracking-normal text-white drop-shadow-[0_2px_20px_rgba(0,0,0,0.7)] md:text-8xl">
                  {item.word.split("").map((char, charIndex) => (
                    <span
                      key={charIndex}
                      className="story-char"
                      style={{ "--char-delay": index === active ? `${charIndex * 90}ms` : "0ms" }}
                    >
                      {char}
                    </span>
                  ))}
                </div>
                <p className="mx-auto mt-6 max-w-xl text-base leading-8 text-white/80 drop-shadow-[0_1px_10px_rgba(0,0,0,0.8)] md:text-lg">
                  {item.desc}
                </p>
              </div>
            ))}
          </div>

          <div className="flex justify-center gap-2">
            {STORY_WORDS.map((item, index) => (
              <span
                key={item.key}
                className={cn(
                  "h-1 rounded-full transition-all duration-300",
                  index === active ? "w-8 bg-primary" : "w-3 bg-border"
                )}
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/* ── 交互闭环图：保留原版五段流光弧线、浮动节点与中心记忆卡 ── */
function LoopVisual() {
  const [activeKey, setActiveKey] = useState("copilot");
  const activeModule = LOOP_MODULES.find((item) => item.key === activeKey) || LOOP_MODULES[3];

  return (
    <div className="relative">
      <div className="grid gap-4 md:hidden">
        <DetailPanel module={activeModule} compact />

        <div className="grid grid-cols-2 gap-2">
          {LOOP_MODULES.map((item) => (
            <LoopNode
              key={item.key}
              item={item}
              active={item.key === activeKey}
              onSelect={setActiveKey}
              mobile
            />
          ))}
        </div>

        <CenterMemoryCard activeModule={activeModule} mobile />

        <div className="rounded-2xl border border-primary/15 bg-primary/8 px-4 py-3 text-sm text-dim">
          训练 → 评估 → 画像更新 → 下一轮更精准
        </div>
      </div>

      <div className="relative hidden h-[760px] md:block">
        <div className="absolute inset-0 rounded-[36px] border border-border/80 bg-card/82 shadow-[0_30px_100px_rgba(15,23,42,0.08)] backdrop-blur-sm" />
        <div className="absolute inset-y-8 left-8 right-[36%] rounded-[32px] border border-primary/10 bg-gradient-to-br from-primary/[0.035] via-transparent to-teal/[0.045]" />

        <div className="absolute inset-y-8 left-8 right-[36%]">
          <svg
            viewBox="0 0 440 620"
            className="absolute inset-0 h-full w-full"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
          >
            <defs>
              <marker
                id="loop-arrow"
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="8"
                markerHeight="8"
                orient="auto-start-reverse"
              >
                <path d="M0 0 L8 4 L0 8 Z" fill="rgba(245,158,11,0.42)" />
              </marker>
            </defs>
            <circle cx="220" cy="310" r="176" stroke="rgba(245,158,11,0.14)" strokeWidth="1.5" strokeDasharray="10 16" />
            <circle cx="220" cy="310" r="138" stroke="rgba(20,184,166,0.08)" strokeWidth="1.2" />
            <path
              d="M78 168 A176 176 0 0 1 220 134"
              stroke="rgba(245,158,11,0.32)"
              strokeWidth="2"
              strokeLinecap="round"
              markerEnd="url(#loop-arrow)"
              className="loop-beam"
              style={{ "--beam-delay": "0s" }}
            />
            <path
              d="M224 134 A176 176 0 0 1 362 172"
              stroke="rgba(34,197,94,0.28)"
              strokeWidth="2"
              strokeLinecap="round"
              markerEnd="url(#loop-arrow)"
              className="loop-beam"
              style={{ "--beam-delay": "0.4s" }}
            />
            <path
              d="M362 176 A176 176 0 0 1 340 432"
              stroke="rgba(59,130,246,0.28)"
              strokeWidth="2"
              strokeLinecap="round"
              markerEnd="url(#loop-arrow)"
              className="loop-beam"
              style={{ "--beam-delay": "0.8s" }}
            />
            <path
              d="M336 436 A176 176 0 0 1 116 500"
              stroke="rgba(20,184,166,0.32)"
              strokeWidth="2"
              strokeLinecap="round"
              markerEnd="url(#loop-arrow)"
              className="loop-beam"
              style={{ "--beam-delay": "1.2s" }}
            />
            <path
              d="M112 494 A176 176 0 0 1 78 168"
              stroke="rgba(251,146,60,0.28)"
              strokeWidth="2"
              strokeLinecap="round"
              markerEnd="url(#loop-arrow)"
              className="loop-beam"
              style={{ "--beam-delay": "1.6s" }}
            />
            <path d="M220 310 L78 168" stroke="rgba(245,158,11,0.08)" strokeWidth="1.5" />
            <path d="M220 310 L220 134" stroke="rgba(34,197,94,0.08)" strokeWidth="1.5" />
            <path d="M220 310 L362 172" stroke="rgba(59,130,246,0.08)" strokeWidth="1.5" />
            <path d="M220 310 L340 432" stroke="rgba(20,184,166,0.08)" strokeWidth="1.5" />
            <path d="M220 310 L116 500" stroke="rgba(251,146,60,0.08)" strokeWidth="1.5" />
          </svg>

          {LOOP_MODULES.map((item) => (
            <LoopNode
              key={item.key}
              item={item}
              active={item.key === activeKey}
              onSelect={setActiveKey}
              className={item.nodeClass}
            />
          ))}

          <div className="loop-shell absolute z-10 left-1/2 top-1/2 w-[220px] -translate-x-1/2 -translate-y-1/2">
            <CenterMemoryCard activeModule={activeModule} />
          </div>
        </div>

        <div className="absolute bottom-14 left-8 right-[36%] flex justify-center">
          <div className="rounded-full border border-primary/15 bg-bg/88 px-4 py-3 text-center text-sm text-dim shadow-sm backdrop-blur-sm">
            训练 → 评估 → 画像更新 → 下一轮更精准
          </div>
        </div>

        <div className="absolute right-8 top-8 bottom-8 w-[32%]">
          <div key={activeModule.key} className="detail-panel-enter h-full">
            <DetailPanel module={activeModule} />
          </div>
        </div>
      </div>
    </div>
  );
}

function LoopNode({ item, active, onSelect, className, mobile = false }) {
  const Icon = item.icon;
  const motionDelay = `${(Number(item.step) - 1) * 0.35}s`;

  return (
    <button
      type="button"
      onClick={() => onSelect(item.key)}
      onFocus={() => onSelect(item.key)}
      onMouseEnter={mobile ? undefined : () => onSelect(item.key)}
      className={cn(
        mobile
          ? "rounded-[20px] border bg-card/96 p-3 text-left shadow-[0_18px_50px_rgba(15,23,42,0.08)] backdrop-blur-sm"
          : "absolute rounded-[22px] border bg-card/96 p-4 text-left shadow-[0_24px_80px_rgba(15,23,42,0.08)] backdrop-blur-sm transition-all duration-300 hover:-translate-y-1",
        item.borderClass,
        active
          ? cn("scale-[1.02] opacity-100 shadow-[0_28px_90px_rgba(15,23,42,0.12)]", item.accentBorder)
          : "opacity-88 hover:opacity-100",
        className
      )}
    >
      <div className={cn(!mobile && "loop-node-body")} style={!mobile ? { "--float-delay": motionDelay } : undefined}>
        <div className="flex items-start justify-between gap-3">
          <div className={cn("flex h-10 w-10 items-center justify-center rounded-2xl", item.iconClass)}>
            <Icon size={18} />
          </div>
          <div className="flex items-center gap-2">
            {active && (
              <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-medium", item.accentBg, item.accentText)}>
                当前
              </span>
            )}
            <div className="rounded-full border border-border/70 px-2 py-0.5 text-[10px] uppercase tracking-[0.18em] text-dim">
              {item.step}
            </div>
          </div>
        </div>

        <div className="mt-4">
          <div className={cn("text-base font-semibold", active && item.accentText)}>{item.title}</div>
          <div className="mt-1 text-sm text-dim">{item.headline}</div>
        </div>
      </div>
    </button>
  );
}

function DetailPanel({ module, compact = false }) {
  const Icon = module.icon;

  return (
    <Card
      className={cn(
        "h-full rounded-[30px] border-border/80 bg-card/96 shadow-[0_28px_90px_rgba(15,23,42,0.08)] backdrop-blur-sm",
        module.highlight && "shadow-[0_32px_100px_rgba(20,184,166,0.14)]"
      )}
    >
      <CardContent className={cn("p-5 md:p-6", compact && "p-5")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            className={cn(
              "inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3 py-1 text-xs font-medium",
              module.accentBorder,
              module.accentBg,
              module.accentText
            )}
          >
            <span>{module.step} / 05</span>
          </div>
        </div>

        <div className="mt-5 flex items-start gap-4">
          <div className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl", module.iconClass)}>
            <Icon size={20} />
          </div>
          <div>
            <div className="text-2xl font-display font-bold tracking-tight">{module.title}</div>
            <div className="mt-1 text-sm text-dim">{module.headline}</div>
          </div>
        </div>

        <p className="mt-5 text-sm leading-7 text-dim">{module.desc}</p>

        <div className="mt-5">
          <div className="text-xs font-medium text-dim">系统会读取</div>
          <div className="mt-3 flex flex-wrap gap-2">
            {module.reads.map((tag) => (
              <span key={tag} className="rounded-full border border-border/70 bg-bg/80 px-2.5 py-1 text-xs text-dim">
                {tag}
              </span>
            ))}
          </div>
        </div>

        <div className={cn("mt-5 rounded-[24px] border p-4", module.previewClass)}>
          <div className="text-xs font-medium text-dim">运转过程</div>
          <div className="mt-3 space-y-2.5 text-sm leading-7">
            {module.preview.map((line) => (
              <div key={line.label}>
                <span className={cn("font-medium", line.tone)}>{line.label}</span>
                <span className="text-dim"> &gt; </span>
                <span className="text-dim">{line.text}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-5">
          <div className="text-xs font-medium text-dim">写回长期记忆</div>
          <div className="mt-3 flex flex-wrap gap-2">
            {module.writeback.map((tag) => (
              <span key={tag} className={cn("rounded-full px-2.5 py-1 text-xs font-medium", module.chipClass)}>
                {tag}
              </span>
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function CenterMemoryCard({ activeModule, mobile = false }) {
  const ActiveIcon = activeModule.icon;

  return (
    <Card
      className={cn(
        "rounded-[28px] border-primary/18 bg-card/96 shadow-[0_26px_90px_rgba(245,158,11,0.14)] backdrop-blur-sm",
        !mobile && "animate-glow-pulse"
      )}
    >
      <CardContent className="p-4">
        <div className="inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-primary">
          <Repeat size={11} />
          长期记忆
        </div>

        <h3 className={cn("mt-3 font-display font-bold leading-tight tracking-tight", mobile ? "text-xl" : "text-base")}>
          统一保存你的面试轨迹
        </h3>

        <div className="mt-3 grid gap-1.5">
          {["Session Context", "Topic Mastery", "Global Profile"].map((item) => (
            <div
              key={item}
              className="rounded-xl border border-border/80 bg-bg/85 px-3 py-1.5 text-xs text-dim shadow-sm"
            >
              {item}
            </div>
          ))}
        </div>

        <div className="mt-3 rounded-xl border border-border/80 bg-bg/85 p-2.5 shadow-sm">
          <div className="text-[10px] uppercase tracking-[0.2em] text-dim">当前正在驱动</div>
          <div className="mt-1.5 flex items-center gap-2">
            <div className={cn("flex h-7 w-7 items-center justify-center rounded-lg", activeModule.iconClass)}>
              <ActiveIcon size={13} />
            </div>
            <div>
              <div className={cn("text-xs font-semibold", activeModule.accentText)}>{activeModule.title}</div>
              <div className="text-[11px] text-dim">{activeModule.headline}</div>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

/* ── 工作台三幕滚动舞台：实景光影底图 + 连续滚动 3D 视差镜头 + 多层悬浮平面 ── */
function ShowcaseStage() {
  const trackRef = useRef(null);
  const [scrollState, setScrollState] = useState({ activeIndex: 0, progress: 0, local: 0.45 });
  const [manualIndex, setManualIndex] = useState(0);
  const [stickyEnabled, setStickyEnabled] = useState(false);

  useEffect(() => {
    const mediaMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const mediaDesktop = window.matchMedia("(min-width: 1024px) and (min-height: 660px)");
    const syncMode = () => setStickyEnabled(!mediaMotion.matches && mediaDesktop.matches);
    syncMode();
    mediaMotion.addEventListener("change", syncMode);
    mediaDesktop.addEventListener("change", syncMode);
    return () => {
      mediaMotion.removeEventListener("change", syncMode);
      mediaDesktop.removeEventListener("change", syncMode);
    };
  }, []);

  useEffect(() => {
    if (!stickyEnabled) return;
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const el = trackRef.current;
        if (!el) return;
        const total = el.offsetHeight - window.innerHeight;
        if (total <= 0) return;
        const progress = Math.min(Math.max(-el.getBoundingClientRect().top / total, 0), 0.9999);
        const scaled = progress * STAGE_ACTS.length;
        const activeIndex = Math.min(STAGE_ACTS.length - 1, Math.floor(scaled));
        const local = Math.min(Math.max(scaled - activeIndex, 0), 1);
        setScrollState({ activeIndex, progress, local });
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
    };
  }, [stickyEnabled]);

  const activeIndex = stickyEnabled ? scrollState.activeIndex : manualIndex;
  const current = STAGE_ACTS[activeIndex] || STAGE_ACTS[0];
  const local = stickyEnabled ? scrollState.local : 0.45;

  // 连续滚动驱动的 3D 镜头参数：进入微仰 -> 居中聚焦 -> 滑出前倾
  const centered = local - 0.5;
  const camStyle = stickyEnabled
    ? {
        "--cam-rx": `${(4 - local * 7).toFixed(2)}deg`,
        "--cam-ry": `${(-3.5 + local * 7).toFixed(2)}deg`,
        "--cam-scale": (0.985 + (1 - Math.abs(centered) * 2) * 0.025).toFixed(3),
        "--float-y": `${(centered * -26).toFixed(1)}px`,
        "--bg-scale": (1.03 + local * 0.05).toFixed(3),
      }
    : {
        "--cam-rx": "0deg",
        "--cam-ry": "0deg",
        "--cam-scale": 1,
        "--float-y": "0px",
        "--bg-scale": 1.03,
      };

  const selectAct = useCallback(
    (index) => {
      setManualIndex(index);
      if (!stickyEnabled) return;
      const el = trackRef.current;
      if (!el) return;
      const total = el.offsetHeight - window.innerHeight;
      if (total <= 0) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      const targetProgress = (index + 0.35) / STAGE_ACTS.length;
      window.scrollTo({ top: top + targetProgress * total, behavior: "smooth" });
    },
    [stickyEnabled],
  );

  return (
    <section
      id="preview"
      ref={trackRef}
      className={cn(
        "showcase-track relative border-t border-white/[0.06]",
        stickyEnabled ? "h-[280svh]" : "py-20 md:py-24",
      )}
    >
      <div
        className={cn(
          "relative overflow-hidden",
          stickyEnabled
            ? "sticky top-[64px] flex h-[calc(100svh-64px)] flex-col justify-between"
            : "",
        )}
        style={camStyle}
      >
        {/* 实景氛围层：随三幕平滑交叉淡入淡出，与上半段暖琥珀电影感一脉相承 */}
        <div className="pointer-events-none absolute inset-0" aria-hidden="true">
          {STAGE_ACTS.map((act, idx) => (
            <img
              key={act.key}
              src={act.scene}
              alt=""
              loading="lazy"
              className={cn(
                "stage-scene-photo absolute inset-0 h-full w-full object-cover object-center transition-opacity duration-700",
                idx === activeIndex ? "opacity-48" : "opacity-0",
              )}
            />
          ))}
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_78%_68%_at_50%_46%,rgba(245,158,11,0.18),rgba(9,9,11,0.56)_56%,rgba(9,9,11,0.96)_100%)]" />
          <div className="absolute inset-0 bg-gradient-to-b from-bg via-bg/30 to-bg" />
          <div className="stage-floor-grid" />
        </div>

        <div
          className={cn(
            "relative z-10 mx-auto flex w-full max-w-7xl flex-1 flex-col px-6 md:px-10",
            stickyEnabled ? "justify-between py-7 lg:py-8" : "gap-8",
          )}
        >
          <div className="mx-auto max-w-4xl text-center">
            <div className="font-mono text-xs uppercase tracking-[0.24em] text-primary">
              工作台 · {current.index} / 0{STAGE_ACTS.length}
            </div>
            <h2
              key={current.key}
              className="stage-title-enter mt-2.5 text-balance font-serif text-3xl font-bold leading-tight tracking-normal text-text drop-shadow-[0_4px_24px_rgba(0,0,0,0.65)] md:text-4xl lg:text-[44px] lg:leading-[1.18]"
            >
              {current.titlePrefix}
              <span className="mt-1 block text-primary sm:mt-0 sm:inline">{current.titleAccent}</span>
            </h2>
            <p className="mx-auto mt-2.5 max-w-2xl text-balance text-sm leading-7 text-dim md:text-base">{current.summary}</p>
          </div>

          <div className="stage-camera-wrap relative flex min-h-0 flex-1 items-center justify-center py-4 lg:py-5">
            <div key={current.key} className="stage-camera-rig relative z-10 w-full max-w-5xl">
              {current.key === "profile" && <ProfileStageAct />}
              {current.key === "copilot" && <CopilotStageAct />}
              {current.key === "job-prep" && <JobPrepStageAct />}
            </div>
          </div>

          <div className="stage-controls flex items-center justify-center gap-3 sm:gap-6" role="tablist" aria-label="工作台三幕展示">
            {STAGE_ACTS.map((act, idx) => {
              const isActive = idx === activeIndex;
              const segmentProgress = stickyEnabled
                ? Math.min(Math.max(scrollState.progress * STAGE_ACTS.length - idx, 0), 1)
                : isActive
                  ? 1
                  : 0;
              return (
                <button
                  key={act.key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => selectAct(idx)}
                  style={{ "--seg-progress": segmentProgress }}
                  className={cn(
                    "stage-tab relative flex min-h-[42px] flex-1 max-w-[186px] items-center justify-center gap-2 px-2 text-xs font-medium transition-colors sm:text-sm",
                    isActive ? "text-text" : "text-dim hover:text-text/85",
                  )}
                >
                  <span className={cn("font-mono text-[11px]", isActive ? "text-primary" : "text-dim/60")}>
                    {act.index}
                  </span>
                  <span className="truncate">{act.tab}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}

function ProfileStageAct() {
  const domains = [
    { name: "RAG 评估与检索链路", score: 54, weak: 3, barClass: "stage-bar-amber", tag: "优先补强" },
    { name: "分布式事务与一致性", score: 66, weak: 2, barClass: "stage-bar-blue", tag: "进行中" },
    { name: "Go 并发与调度模型", score: 86, weak: 0, barClass: "stage-bar-green", tag: "已稳固" },
  ];

  return (
    <div className="relative grid gap-6 lg:grid-cols-[minmax(0,1.22fr)_minmax(0,0.92fr)] lg:items-start">
      {/* 主前景玻璃甲板：带顶部高光镜面边与深阴影 */}
      <div className="obsidian-plane relative overflow-hidden rounded-[26px] p-6 lg:p-7">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
          <div className="flex items-center gap-2 text-sm font-medium text-text">
            <Clock3 size={15} className="text-primary" />
            <span>今日到期复习</span>
            <span className="font-mono text-primary">3 项</span>
          </div>
          <div className="flex flex-wrap gap-2 font-mono text-[11px]">
            <span className="rounded-md border border-primary/35 bg-primary/15 px-2.5 py-0.5 text-primary">RAG · 召回评估</span>
            <span className="rounded-md border border-white/12 bg-white/[0.05] px-2.5 py-0.5 text-dim">Redis · 缓存击穿</span>
          </div>
        </div>

        <div className="mt-6 space-y-5">
          {domains.map((d, idx) => (
            <div key={d.name}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <div className="flex items-center gap-2.5">
                  <span className="font-medium text-text">{d.name}</span>
                  <span className="font-mono text-[11px] text-dim">{d.tag}</span>
                </div>
                <div className="flex items-center gap-3 font-mono text-xs tabular-nums">
                  {d.weak > 0 && <span className="text-red">待补 {d.weak}</span>}
                  <span className="text-base font-semibold text-text">{d.score}</span>
                </div>
              </div>
              <div className="mt-2.5 h-2.5 overflow-hidden rounded-full bg-white/[0.08]">
                <div
                  className={cn("stage-bar h-full rounded-full", d.barClass)}
                  style={{ width: `${d.score}%`, "--bar-delay": `${idx * 110}ms` }}
                />
              </div>
            </div>
          ))}
        </div>

        <div className="mt-7 grid grid-cols-3 divide-x divide-white/[0.08] border-t border-white/[0.08] pt-5">
          {[
            { label: "累计训练", value: "14 场" },
            { label: "综合均分", value: "7.6 / 10" },
            { label: "近三场提升", value: "+0.8", accent: "text-green" },
          ].map((stat, idx) => (
            <div key={stat.label} className={cn(idx > 0 && "pl-5")}>
              <div className="font-mono text-[11px] text-dim">{stat.label}</div>
              <div className={cn("mt-1 font-mono text-xl font-semibold tabular-nums sm:text-2xl", stat.accent || "text-text")}>
                {stat.value}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 右侧独立错落浮层：向上偏移 + 独立悬浮洞察卡片打破单框平铺 */}
      <div className="flex flex-col gap-5 lg:-mt-4">
        <div className="obsidian-plane relative overflow-hidden rounded-[24px] p-6">
          <div className="flex items-center justify-between text-sm font-medium text-text">
            <span className="inline-flex items-center gap-1.5">
              <TrendingUp size={15} className="text-primary" />
              近 6 场评分轨迹
            </span>
            <span className="font-mono text-xs font-semibold text-primary">5.8 → 8.1</span>
          </div>
          <svg viewBox="0 0 360 124" className="mt-4 h-32 w-full" aria-hidden="true">
            <defs>
              <linearGradient id="stage-curve-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="rgba(245,158,11,0.38)" />
                <stop offset="100%" stopColor="rgba(245,158,11,0)" />
              </linearGradient>
            </defs>
            <line x1="0" y1="24" x2="360" y2="24" stroke="rgba(255,255,255,0.07)" />
            <line x1="0" y1="62" x2="360" y2="62" stroke="rgba(255,255,255,0.07)" />
            <line x1="0" y1="100" x2="360" y2="100" stroke="rgba(255,255,255,0.07)" />
            <path
              d="M14 90 L80 78 L146 68 L212 52 L278 36 L344 18 L344 114 L14 114 Z"
              fill="url(#stage-curve-fill)"
            />
            <path
              d="M14 90 L80 78 L146 68 L212 52 L278 36 L344 18"
              fill="none"
              stroke="#f59e0b"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="stage-curve-line"
            />
            {[
              [14, 90], [80, 78], [146, 68], [212, 52], [278, 36], [344, 18],
            ].map(([cx, cy], idx) => (
              <circle
                key={idx}
                cx={cx}
                cy={cy}
                r={idx === 5 ? 5.5 : 3.5}
                fill="#f59e0b"
                stroke="#0e0e14"
                strokeWidth="2"
              />
            ))}
          </svg>
        </div>

        <div className="stage-float-card obsidian-plane-amber rounded-[22px] p-5 lg:-ml-6">
          <div className="flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.14em] text-primary">
            <span>高频表达观察</span>
            <span>出现 4 次</span>
          </div>
          <p className="mt-2.5 text-sm leading-7 text-text">
            面对高并发架构追问时，容易直接给组件方案，跳过容量估算与 SLA 前提条件。
          </p>
          <div className="mt-2 font-mono text-xs text-dim">问题拆解 · 最近记录 04-12 简历模拟</div>
        </div>
      </div>
    </div>
  );
}

function CopilotStageAct() {
  return (
    <div className="relative grid gap-6 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.12fr)] lg:items-center">
      <div className="obsidian-plane flex flex-col justify-between rounded-[26px] p-6">
        <div className="flex items-center justify-between border-b border-white/[0.08] pb-3.5 text-xs">
          <span className="font-medium text-text">双路实时转写</span>
          <span className="inline-flex items-center gap-2 font-mono text-green">
            <span className="stage-wave" aria-hidden="true">
              <i /><i /><i /><i />
            </span>
            系统音频 + 麦克风
          </span>
        </div>

        <div className="mt-5 space-y-4 text-sm">
          <div className="border-l-2 border-white/25 pl-3.5">
            <div className="font-mono text-[11px] text-dim">面试官</div>
            <p className="mt-1 leading-6 text-text/90">
              如果大促期间读请求突然翻倍，数据库 CPU 打满，你会优先排查和动哪一层？
            </p>
          </div>
          <div className="border-l-2 border-primary/75 pl-3.5">
            <div className="font-mono text-[11px] text-primary">我</div>
            <p className="mt-1 leading-6 text-dim">
              先看监控区分慢 SQL 还是热点 key 击穿缓存，先止血保核心链路，再决定扩容或加本地缓存…
            </p>
          </div>
          <div className="rounded-xl border border-primary/40 bg-primary/[0.1] px-4 py-3 shadow-[0_8px_28px_rgba(245,158,11,0.12)]">
            <div className="font-mono text-[11px] text-primary">面试官 · 正在追问</div>
            <p className="mt-1 leading-6 text-text">
              假设就是热点 key 失效触发回源，单靠分布式锁会遇到什么问题？
            </p>
          </div>
        </div>
      </div>

      <div className="relative">
        <div className="stage-scan-panel obsidian-plane-amber relative overflow-hidden rounded-[26px] p-6 lg:p-7">
          <div className="flex items-center justify-between border-b border-white/[0.1] pb-3.5">
            <span className="font-mono text-xs font-medium text-primary">预测下一步追问</span>
            <span className="font-mono text-[11px] text-dim">延迟 &lt; 1.2s</span>
          </div>

          <div className="mt-4 text-lg font-semibold leading-snug text-text">
            锁竞争雪崩、看门狗续期失败，以及 logical expire / singleflight 的取舍
          </div>

          <ol className="mt-4 space-y-2.5 border-t border-white/[0.08] pt-4 text-sm leading-6 text-dim">
            <li className="flex gap-2.5">
              <span className="font-mono text-green">01</span>
              <span>先点痛点：大量请求阻塞等锁会拖垮工作线程，甚至触发上游重试放大流量。</span>
            </li>
            <li className="flex gap-2.5">
              <span className="font-mono text-green">02</span>
              <span>给分层解法：进程内用 singleflight 合并回源，跨节点用逻辑过期异步刷新。</span>
            </li>
            <li className="flex gap-2.5">
              <span className="font-mono text-green">03</span>
              <span>补工程兜底：设置回源超时与旧值降级开关，避免 DB 拖死整个实例。</span>
            </li>
          </ol>
        </div>

        {/* 独立前景高危提示浮卡：错层叠压，带独立视差与暖红光边 */}
        <div className="stage-float-card mt-4 flex items-start gap-3 rounded-2xl border border-red/40 bg-[#1a0d10]/92 px-4 py-3.5 text-xs leading-6 shadow-[0_24px_60px_rgba(0,0,0,0.75)] backdrop-blur-xl lg:-mt-4 lg:ml-8">
          <ShieldAlert size={15} className="mt-0.5 shrink-0 text-red" />
          <p className="text-dim">
            <span className="font-semibold text-red">历史高危提醒：</span>
            你在 04-08 专项训练中漏掉了「未拿到锁的请求返回旧数据还是快速降级」，这次顺手补齐。
          </p>
        </div>
      </div>
    </div>
  );
}

function JobPrepStageAct() {
  const rows = [
    {
      area: "高并发缓存一致性与削峰",
      risk: "高危",
      riskClass: "text-red",
      proof: "订单中心压测与队列削峰改造（QPS 量化）",
      gap: "补齐热点 key 降级开关",
      highlight: true,
    },
    {
      area: "MySQL 事务隔离与慢查询排障",
      risk: "高危",
      riskClass: "text-red",
      proof: "账务流水索引优化与死锁排查",
      gap: "补齐消息最终一致性对账",
      highlight: true,
    },
    {
      area: "服务治理与灰度发布回滚",
      risk: "中危",
      riskClass: "text-primary",
      proof: "多活切流与熔断降级预案",
      gap: "补充回滚 SLO 指标口径",
      highlight: false,
    },
  ];

  return (
    <div className="relative">
      <div className="obsidian-plane relative overflow-hidden rounded-[26px] p-6 lg:p-8">
        <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-white/[0.1] pb-4">
          <div>
            <div className="text-lg font-semibold text-text">后端研发工程师 · 交易核心组</div>
            <p className="mt-1 text-xs text-dim">
              异步削峰项目高度对位，但分布式一致性与对账细节需优先补齐。
            </p>
          </div>
          <span className="rounded-full border border-primary/35 bg-primary/15 px-3 py-1 font-mono text-xs text-primary">
            8 道定向追问已就绪
          </span>
        </div>

        <div className="mt-2 divide-y divide-white/[0.07]">
          <div className="hidden grid-cols-[minmax(0,1.15fr)_64px_minmax(0,1.25fr)_minmax(0,1fr)] gap-4 py-3 font-mono text-[11px] uppercase tracking-[0.12em] text-dim/70 md:grid">
            <span>岗位核心考点</span>
            <span>风险</span>
            <span>优先拿来讲的简历经历</span>
            <span>面试前优先补强</span>
          </div>

          {rows.map((row) => (
            <div
              key={row.area}
              className={cn(
                "grid gap-2 py-4 text-sm md:grid-cols-[minmax(0,1.15fr)_64px_minmax(0,1.25fr)_minmax(0,1fr)] md:items-center md:gap-4",
                row.highlight && "border-l-2 border-primary/60 bg-gradient-to-r from-primary/[0.09] via-primary/[0.02] to-transparent pl-3 md:-mx-3 md:rounded-r-xl md:pr-3",
              )}
            >
              <div className="font-medium text-text">{row.area}</div>
              <div className={cn("font-mono text-xs font-semibold", row.riskClass)}>{row.risk}</div>
              <div className="text-xs leading-6 text-green/95">{row.proof}</div>
              <div className="text-xs leading-6 text-dim">{row.gap}</div>
            </div>
          ))}
        </div>
      </div>

      {/* 悬浮底部优先补强指令条 */}
      <div className="stage-float-card obsidian-plane-amber mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl px-5 py-3.5 font-mono text-xs text-dim lg:-mt-3 lg:mx-8">
        <span>优先补强顺序：<strong className="font-medium text-text">一致性对账 → 路由键选择 → 缓存降级</strong></span>
        <span className="text-primary">训练完成后自动写回长期画像</span>
      </div>
    </div>
  );
}

/* ── 使用方式：非对称实景 Bento 舞台（含可复制自部署命令） ── */
function StartModesBento({ startRef, navigate }) {
  const [copied, setCopied] = useState(false);
  const deployLines = [
    "git clone https://github.com/AnnaSuSu/TechSpar.git",
    "cd TechSpar && docker compose up -d",
  ];
  const deployCommand = deployLines.join(" && ");
  const webMode = START_MODES.find((item) => item.key === "web") || START_MODES[0];
  const desktopMode = START_MODES.find((item) => item.key === "desktop") || START_MODES[1];
  const selfHostMode = START_MODES.find((item) => item.key === "self-host") || START_MODES[2];

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(deployCommand);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // 剪贴板不可用时静默忽略
    }
  };

  return (
    <section id="start" ref={startRef} className="scroll-reveal relative border-t border-white/[0.06] px-6 py-20 md:px-10 md:py-28">
      <div className="mx-auto max-w-7xl">
        <div className="reveal-item flex flex-col gap-6 md:flex-row md:items-end md:justify-between" style={revealStyle(0.04)}>
          <SectionHeading
            label="使用方式"
            title={landingOverrides?.startTitle || "在线体验、桌面实战，或部署在自己机器上"}
            desc={landingOverrides?.startDesc || "按你的备面阶段选择入口。Web 端覆盖完整训练闭环，桌面端额外提供实时双路音频 Copilot。"}
          />
          <a
            href={REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-full border border-white/12 bg-white/[0.03] px-4 py-2 text-xs font-medium text-dim transition-colors hover:border-primary/45 hover:text-text md:self-auto"
          >
            GitHub 仓库
            <ArrowUpRight size={13} />
          </a>
        </div>

        <div className="reveal-item mt-12 grid gap-5 lg:grid-cols-12" style={revealStyle(0.1)}>
          {/* 主推 Web 入口：7 列宽幅实景暗琥珀卡片 */}
          <article className="bento-card bento-card-hero group relative flex min-h-[340px] flex-col justify-between overflow-hidden rounded-[26px] p-7 md:p-8 lg:col-span-7">
            <img
              src={momentResume}
              alt=""
              loading="lazy"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover object-right opacity-42 transition-transform duration-700 group-hover:scale-[1.03]"
            />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#0d0d12] via-[#0d0d12]/88 to-[#0d0d12]/25" />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0d0d12]/90 via-transparent to-transparent" />

            <div className="relative z-10 max-w-md">
              <div className="inline-flex items-center gap-2 rounded-full border border-primary/35 bg-primary/15 px-3 py-1 font-mono text-[11px] text-primary">
                <Globe size={13} />
                <span>{webMode.tag}</span>
              </div>
              <h3 className="mt-5 font-serif text-2xl font-bold tracking-tight text-text md:text-3xl">
                {webMode.title}
              </h3>
              <p className="mt-3 text-sm leading-7 text-dim">{webMode.desc}</p>
            </div>

            <div className="relative z-10 mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.08] pt-5">
              <div className="flex flex-wrap gap-2 font-mono text-[11px] text-dim/90">
                {webMode.highlights.map((feat) => (
                  <span key={feat} className="rounded-md border border-white/10 bg-black/40 px-2.5 py-1 backdrop-blur-sm">
                    {feat}
                  </span>
                ))}
              </div>

              <button
                type="button"
                onClick={() => navigate(webMode.internalTo || "/login")}
                className="inline-flex items-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-[#110c04] shadow-[0_10px_30px_rgba(245,158,11,0.3)] transition-all hover:bg-primary-hover"
              >
                {webMode.actionLabel}
                <ArrowRight size={15} className="transition-transform group-hover:translate-x-0.5" />
              </button>
            </div>
          </article>

          {/* 桌面客户端：5 列实景双路音频卡片 */}
          <article className="bento-card group relative flex min-h-[340px] flex-col justify-between overflow-hidden rounded-[26px] p-7 md:p-8 lg:col-span-5">
            <img
              src={momentCopilot}
              alt=""
              loading="lazy"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-50 transition-transform duration-700 group-hover:scale-[1.03]"
            />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#0e0e14]/88 via-[#0e0e14]/60 to-[#0e0e14]/94" />

            <div className="relative z-10">
              <div className="flex items-center justify-between gap-3">
                <div className="inline-flex items-center gap-2 rounded-full border border-teal/35 bg-teal/15 px-3 py-1 font-mono text-[11px] text-teal">
                  <Monitor size={13} />
                  <span>{desktopMode.tag}</span>
                </div>
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-green">
                  <span className="stage-wave" aria-hidden="true">
                    <i /><i /><i /><i />
                  </span>
                  双路音频
                </span>
              </div>

              <h3 className="mt-5 font-serif text-2xl font-bold tracking-tight text-text">
                {desktopMode.title}
              </h3>
              <p className="mt-3 text-sm leading-7 text-dim">{desktopMode.desc}</p>
            </div>

            <div className="relative z-10 mt-8 flex items-center justify-between gap-3 border-t border-white/[0.08] pt-5">
              <span className="font-mono text-[11px] text-dim">声纹区分 · 实时追问预测</span>
              <a
                href={desktopMode.href || RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-full border border-white/18 bg-white/[0.06] px-4 py-2 text-sm font-medium text-text backdrop-blur-sm transition-all hover:border-primary/50 hover:text-primary"
              >
                {desktopMode.actionLabel}
                <ArrowUpRight size={14} />
              </a>
            </div>
          </article>

          {/* 开源自部署：12 列通栏架构与一键复制命令台 */}
          <article className="bento-card group relative overflow-hidden rounded-[26px] p-6 md:p-8 lg:col-span-12">
            <div className="relative z-10 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:items-center lg:gap-10">
              <div>
                <div className="inline-flex items-center gap-2 rounded-full border border-white/12 bg-white/[0.04] px-3 py-1 font-mono text-[11px] text-dim">
                  <Terminal size={13} className="text-primary" />
                  <span>{selfHostMode.tag}</span>
                </div>
                <h3 className="mt-4 font-serif text-2xl font-bold tracking-tight text-text">
                  {selfHostMode.title}
                </h3>
                <p className="mt-2.5 text-sm leading-7 text-dim">{selfHostMode.desc}</p>
                <div className="mt-5">
                  <a
                    href={selfHostMode.href || REPO_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-sm font-medium text-primary transition-colors hover:text-primary-hover"
                  >
                    {selfHostMode.actionLabel}
                    <ArrowUpRight size={14} />
                  </a>
                </div>
              </div>

              <div className="rounded-2xl border border-white/[0.09] bg-[#08080b]/95 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] sm:p-5">
                <div className="flex items-center justify-between gap-3 border-b border-white/[0.07] pb-3 font-mono text-[11px] text-dim">
                  <span>Docker Compose 一键启动</span>
                  <button
                    type="button"
                    onClick={copyCommand}
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[11px] text-text transition-colors hover:border-primary/45 hover:text-primary"
                  >
                    {copied ? <Check size={12} className="text-green" /> : <Copy size={12} />}
                    <span>{copied ? "已复制" : "复制命令"}</span>
                  </button>
                </div>
                <div className="mt-3.5 space-y-1 font-mono text-xs leading-6 text-text/90">
                  {deployLines.map((line) => (
                    <div key={line} className="break-all sm:break-normal">
                      <span className="select-none text-primary">$ </span>
                      <span>{line}</span>
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-dim/80">
                  {selfHostMode.highlights.map((feat) => (
                    <span key={feat}>✓ {feat}</span>
                  ))}
                </div>
              </div>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}

/* ── 碎片刷题 vs 记忆回流对比：划除旧痛点 + 实时滚动记忆回流凭条 ── */
function MemoryReceiptContrast() {
  const sectionRef = useScrollReveal({ threshold: 0.14 });
  const [inView, setInView] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [headIndex, setHeadIndex] = useState(0);
  const [sliding, setSliding] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReducedMotion(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => setInView(entry.isIntersecting),
      { threshold: 0.15 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [sectionRef]);

  useEffect(() => {
    if (!inView || paused || reducedMotion) return;
    let slideTimer = 0;
    const interval = window.setInterval(() => {
      if (document.hidden) return;
      setSliding(true);
      slideTimer = window.setTimeout(() => {
        setHeadIndex((prev) => (prev + 1) % MEMORY_RECEIPT_ITEMS.length);
        setSliding(false);
      }, 480);
    }, 2400);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(slideTimer);
    };
  }, [inView, paused, reducedMotion]);

  const visibleItems = Array.from({ length: 5 }, (_, idx) => {
    return MEMORY_RECEIPT_ITEMS[(headIndex + idx) % MEMORY_RECEIPT_ITEMS.length];
  });

  return (
    <section
      id="contrast"
      ref={sectionRef}
      className="scroll-reveal contrast-section border-t border-border/50 px-6 py-20 md:px-10 md:py-28"
    >
      <div className="mx-auto max-w-7xl">
        <div className="reveal-item text-center" style={revealStyle(0.04)}>
          <div className="font-mono text-xs uppercase tracking-[0.22em] text-primary">为什么练得久却进步慢</div>
          <h2 className="mt-3 font-serif text-3xl font-bold leading-tight text-text md:text-5xl">
            告别碎片刷题，
            <span className="text-primary">让每一次练习都算数</span>
          </h2>
        </div>

        <div className="reveal-item contrast-split relative mt-12 grid overflow-hidden rounded-[26px] border border-white/[0.09] lg:grid-cols-2" style={revealStyle(0.1)}>
          <span className="contrast-divider-arrow" aria-hidden="true">
            <ArrowRight size={16} />
          </span>

          <article className="relative flex flex-col justify-between gap-6 p-6 sm:p-8 lg:p-10">
            <div>
              <div className="font-mono text-xs uppercase tracking-[0.16em] text-dim">Before</div>
              <h3 className="mt-1.5 font-display text-xl font-semibold text-text">传统碎片备面</h3>
            </div>

            <ul className="contrast-old-list my-auto divide-y divide-white/[0.07] rounded-2xl border border-white/[0.07] bg-[#121216]/90 px-5 py-1">
              {FRAGMENTED_HABITS.map((item, idx) => (
                <li key={item.title} style={{ "--order": idx }} className="flex items-center justify-between gap-4 py-3.5 text-sm">
                  <span className="text-dim">{item.title}</span>
                  <span className="contrast-strike shrink-0 font-mono text-xs text-dim/80">
                    {item.status}
                  </span>
                </li>
              ))}
            </ul>
          </article>

          <article className="relative flex flex-col justify-between gap-6 border-t border-white/[0.08] p-6 sm:p-8 lg:border-l lg:border-t-0 lg:p-10">
            <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
              <img
                src={momentReview}
                alt=""
                loading="lazy"
                className="h-full w-full object-cover object-right opacity-28"
              />
              <div className="absolute inset-0 bg-gradient-to-br from-[#0c0c10]/92 via-[#0c0c10]/72 to-[#16100a]/60" />
            </div>

            <div className="relative z-10 flex items-start justify-between gap-4">
              <div>
                <div className="font-mono text-xs uppercase tracking-[0.16em] text-primary">After · TechSpar</div>
                <h3 className="mt-1.5 font-display text-xl font-semibold text-text">每一场都写回长期记忆</h3>
              </div>

              {!reducedMotion && (
                <button
                  type="button"
                  onClick={() => setPaused((prev) => !prev)}
                  aria-label={paused ? "继续动态记录" : "暂停动态记录"}
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/15 bg-black/45 text-dim backdrop-blur-sm transition-colors hover:border-primary/45 hover:text-text"
                >
                  {paused ? <Play size={13} /> : <Pause size={13} />}
                </button>
              )}
            </div>

            <div className="memory-receipt-frame relative z-10 my-auto">
              <div className="memory-receipt">
                <div className="flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.08em] text-dim">
                  <span>Recent writebacks</span>
                  <span>Memory delta</span>
                </div>

                <div className="memory-roll-window my-3 overflow-hidden">
                  <ul className={cn("memory-roll-list", sliding && "is-sliding")}>
                    {visibleItems.map((item, idx) => (
                      <li
                        key={`${item.topic}-${headIndex}-${idx}`}
                        aria-hidden={idx >= 4}
                        className="memory-roll-row flex items-center gap-3 text-xs"
                      >
                        <span className="truncate font-medium text-text">{item.topic}</span>
                        <span className="shrink-0 font-mono text-[11px] text-dim/75">{item.source}</span>
                        <span className={cn("ml-auto shrink-0 font-mono text-[11px] font-medium tabular-nums", item.tone)}>
                          {item.delta}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="flex items-baseline justify-between border-t border-dashed border-white/20 pt-3 font-mono text-xs text-dim">
                  <span>持续沉淀 · 均分走势</span>
                  <strong className="text-lg font-semibold tabular-nums text-text">5.8 → 8.3</strong>
                </div>
              </div>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}

function SectionHeading({ label, title, desc }) {
  return (
    <div className="max-w-4xl">
      <div className="text-sm font-medium text-primary">{label}</div>
      <h2 className="mt-3 text-2xl font-serif font-bold tracking-normal md:text-4xl">{title}</h2>
      <p className="mt-4 text-sm leading-7 text-dim md:text-base">{desc}</p>
    </div>
  );
}
