import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  Brain,
  BriefcaseBusiness,
  ChevronDown,
  Clock3,
  Download,
  FileText,
  Globe,
  Mic,
  Monitor,
  Repeat,
  ShieldAlert,
  Terminal,
  TrendingUp,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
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

const PREVIEW_TABS = [
  {
    key: "profile",
    label: "长期能力画像",
    summary: "把分散在多次模拟与实战里的错因、掌握度与复习周期聚在同一处。",
  },
  {
    key: "copilot",
    label: "实时面试 Copilot",
    summary: "桌面端分离采集面试官与你的语音，提前半步给出追问预测与回答骨架。",
  },
  {
    key: "job-prep",
    label: "JD 定向备面",
    summary: "把岗位 JD、你的简历和历史薄弱点放到同一张表里，直接产出补强优先级。",
  },
];

const landingOverrides = frontendExtension.landing;

const START_MODES = [
  {
    key: "web",
    icon: Globe,
    tag: "浏览器即开即用",
    title: "Web 在线体验",
    desc: "支持专项训练、简历面试、JD 备面、录音复盘、能力画像与模板简历编辑。配置自己的模型 API Key 即可使用。",
    actionLabel: "进入在线体验",
    internalTo: "/login",
  },
  {
    key: "desktop",
    icon: Monitor,
    tag: "macOS / Windows",
    title: "Electron 桌面客户端",
    desc: "内置本地后端与双路音频采集（麦克风 + 系统会议音频），用于开启完整的实时面试 Copilot 与声纹区分。",
    actionLabel: "下载桌面安装包",
    href: RELEASES_URL,
  },
  {
    key: "self-host",
    icon: Terminal,
    tag: "Docker / Bun 开源",
    title: "自行部署与数据掌控",
    desc: "前后端完整开源，一条 Docker Compose 命令即可跑在自己机器上；所有训练数据支持随时归档导出与迁移。",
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
  const [heroVideoDone, setHeroVideoDone] = useState(false);
  const [heroVideoReady, setHeroVideoReady] = useState(false);
  const [showHeroVideo] = useState(
    () => !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );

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
  const previewRef = useScrollReveal();
  const startRef = useScrollReveal();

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
              className="h-full w-full object-cover object-center"
            />
            {showHeroVideo && (
              <video
                className={cn(
                  "absolute inset-0 h-full w-full object-cover object-center transition-opacity duration-700",
                  heroVideoReady && !heroVideoDone ? "opacity-100" : "opacity-0"
                )}
                poster={heroArt}
                autoPlay
                muted
                playsInline
                preload="auto"
                onCanPlay={() => setHeroVideoReady(true)}
                onLoadedData={() => setHeroVideoReady(true)}
                onEnded={() => setHeroVideoDone(true)}
                onError={() => setHeroVideoDone(true)}
              >
                <source src={heroIntro} type="video/mp4" />
              </video>
            )}
            <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(9,9,11,0.2)_0%,rgba(9,9,11,0.08)_45%,rgba(9,9,11,0.5)_100%)]" />
            <div className="absolute inset-0 bg-gradient-to-t from-bg via-transparent to-bg/20" />
          </div>

          <div className="relative z-10 mx-auto flex max-w-4xl flex-1 flex-col items-center justify-end px-6 pt-[72px] pb-12 text-center">
            <h1 className="text-4xl font-serif font-bold leading-tight tracking-normal md:text-5xl lg:text-6xl md:leading-[1.15] animate-fade-in-up">
              把技术面试做成
              <span className="hero-gradient-text mt-3 block bg-gradient-to-r from-ai-glow via-primary to-orange bg-clip-text text-transparent">
                一条持续进化的闭环
              </span>
            </h1>

            <p className="mt-9 max-w-xl text-base leading-8 tracking-[0.04em] text-dim md:text-lg animate-fade-in-up [animation-delay:0.1s]">
              训练、实战和复盘共用一套长期记忆，<span className="font-medium text-text">越练越懂你</span>。
            </p>

            <div className="mt-12 flex flex-col items-center gap-4 sm:flex-row animate-fade-in-up [animation-delay:0.2s]">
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

          <div className="relative z-10 flex justify-center pb-10 animate-fade-in [animation-delay:0.5s]">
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

        <section id="preview" ref={previewRef} className="scroll-reveal border-t border-border/50 px-6 py-20 md:px-10 md:py-28">
          <div className="mx-auto max-w-7xl">
            <div className="reveal-item" style={revealStyle(0.04)}>
              <SectionHeading
                label="工作台"
                title="薄弱点、实时追问与岗位对位，都在同一处"
                desc="历次复盘、实时辅助和岗位拆解直接连通，不用自己手动翻记录整理笔记。"
              />
            </div>

            <div className="reveal-item mt-10" style={revealStyle(0.1)}>
              <ProductShowcase />
            </div>
          </div>
        </section>

        <section id="start" ref={startRef} className="scroll-reveal border-t border-border/50 px-6 py-20 md:px-10 md:py-24">
          <div className="mx-auto max-w-7xl">
            <div className="reveal-item" style={revealStyle(0.04)}>
              <SectionHeading
                label="使用方式"
                title={landingOverrides?.startTitle || "在线体验、桌面实战，或部署在自己机器上"}
                desc={landingOverrides?.startDesc || "按你的备面阶段选择入口。Web 端覆盖完整训练闭环，桌面端额外提供实时双路音频 Copilot。"}
              />
            </div>

            <div
              className="reveal-item mt-10 grid overflow-hidden rounded-2xl border border-border/70 bg-card/55 divide-y divide-border/70 md:grid-cols-3 md:divide-x md:divide-y-0"
              style={revealStyle(0.1)}
            >
              {START_MODES.map((item) => {
                const Icon = item.icon;
                return (
                  <div key={item.key} className="flex flex-col justify-between p-6 md:p-7">
                    <div>
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-border/70 bg-bg text-primary">
                          <Icon size={18} />
                        </div>
                        <span className="text-xs text-dim">{item.tag}</span>
                      </div>
                      <h3 className="mt-5 text-lg font-display font-semibold text-text">{item.title}</h3>
                      <p className="mt-2.5 text-sm leading-6 text-dim">{item.desc}</p>
                    </div>

                    <div className="mt-6 border-t border-border/50 pt-4">
                      {item.internalTo ? (
                        <button
                          type="button"
                          onClick={() => navigate(item.internalTo)}
                          className="inline-flex items-center gap-1.5 text-sm font-medium text-primary transition-colors hover:text-primary-hover"
                        >
                          {item.actionLabel}
                          <ArrowRight size={14} />
                        </button>
                      ) : (
                        <a
                          href={item.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-sm font-medium text-text transition-colors hover:text-primary"
                        >
                          {item.actionLabel}
                          <ArrowUpRight size={14} />
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div
              className="reveal-item mt-16 rounded-2xl border border-border/70 bg-card/70 px-6 py-12 text-center md:px-12 md:py-16"
              style={revealStyle(0.16)}
            >
              <h2 className="mx-auto max-w-2xl font-serif text-3xl font-bold leading-snug text-text md:text-4xl">
                把下一场面试，变成有积累的训练
              </h2>
              <p className="mx-auto mt-4 max-w-xl text-sm leading-7 text-dim md:text-base">
                {landingOverrides?.closingDesc || "登录后配好模型 API Key 即可开练，或直接下载桌面客户端开启实时面试辅助。"}
              </p>
              <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
                <Button variant="default" size="lg" onClick={() => navigate("/login")}>
                  {landingOverrides?.closingPrimaryLabel || "在线体验"}
                  <ArrowRight size={16} />
                </Button>
                <Button variant="outline" size="lg" asChild>
                  <a href={RELEASES_URL} target="_blank" rel="noopener noreferrer">
                    <Download size={15} />
                    下载桌面端
                  </a>
                </Button>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-border/60 px-6 py-10 md:px-10">
        <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-6 sm:flex-row sm:items-center">
          <div className="flex items-center gap-3">
            <Logo className="h-6 w-6 shrink-0" />
            <div>
              <div className="text-sm font-display font-bold text-text">TechSpar</div>
              <div className="text-xs text-dim">从刷题到实战的技术面试陪练系统</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-dim">
            <button
              type="button"
              onClick={() => navigate("/login")}
              className="transition-colors hover:text-text"
            >
              {landingOverrides?.footerStartLabel || "在线体验"}
            </button>
            <a
              href={RELEASES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-dim transition-colors hover:text-text"
            >
              桌面端下载
            </a>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-dim transition-colors hover:text-text"
            >
              GitHub
            </a>
            <a
              href={SPONSOR_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-dim transition-colors hover:text-text"
            >
              {landingOverrides?.footerSponsorLabel || "爱发电赞助"}
            </a>
          </div>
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

/* ── 工作台核心视图 ── */
function ProductShowcase() {
  const [activeTab, setActiveTab] = useState("profile");
  const current = PREVIEW_TABS.find((tab) => tab.key === activeTab) || PREVIEW_TABS[0];

  return (
    <div>
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div
          role="tablist"
          aria-label="工作台核心视图"
          className="inline-flex flex-wrap gap-1 rounded-xl border border-border/75 bg-card/80 p-1"
        >
          {PREVIEW_TABS.map((tab) => {
            const active = tab.key === activeTab;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.key)}
                className={cn(
                  "rounded-lg px-3.5 py-2 text-sm font-medium transition-colors",
                  active
                    ? "bg-primary/15 text-primary"
                    : "text-dim hover:text-text"
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <p className="text-sm text-dim md:max-w-md md:text-right">{current.summary}</p>
      </div>

      <div className="mt-5 overflow-hidden rounded-2xl border border-border/80 bg-[#101014]">
        <div key={activeTab} className="panel-fade-in p-5 md:p-7">
          {activeTab === "profile" && <ProfilePreviewSurface />}
          {activeTab === "copilot" && <CopilotPreviewSurface />}
          {activeTab === "job-prep" && <JobPrepPreviewSurface />}
        </div>
      </div>
    </div>
  );
}

function ProfilePreviewSurface() {
  const domains = [
    { name: "RAG 评估与检索链路", score: 54, weak: 3, tone: "bg-primary" },
    { name: "分布式事务与一致性", score: 66, weak: 2, tone: "bg-info" },
    { name: "Go 并发与调度模型", score: 86, weak: 0, tone: "bg-green" },
  ];

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.9fr)]">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/25 bg-primary/[0.05] px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-medium text-text">
            <Clock3 size={15} className="text-primary" />
            今日到期复习
            <span className="text-primary">3 个知识点</span>
          </div>
          <div className="flex flex-wrap gap-1.5 text-xs text-dim">
            <span className="rounded-md border border-border/70 bg-bg px-2 py-0.5">RAG · 召回评估</span>
            <span className="rounded-md border border-border/70 bg-bg px-2 py-0.5">Redis · 缓存击穿</span>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          {[
            { label: "累计练习", value: "14 场", sub: "覆盖 5 个领域" },
            { label: "综合均分", value: "7.6", sub: "满分 10 分" },
            { label: "近期趋势", value: "+0.8", sub: "较前三场均分", accent: "text-green" },
          ].map((stat) => (
            <div key={stat.label} className="rounded-xl border border-border/70 bg-card/85 p-3.5">
              <div className="text-xs text-dim">{stat.label}</div>
              <div className={cn("mt-1.5 text-2xl font-bold tabular-nums", stat.accent || "text-text")}>
                {stat.value}
              </div>
              <div className="mt-1 text-[11px] text-dim">{stat.sub}</div>
            </div>
          ))}
        </div>

        <div className="rounded-xl border border-border/70 bg-card/85 p-4">
          <div className="text-sm font-semibold text-text">焦点领域掌握度</div>
          <div className="mt-4 space-y-3.5">
            {domains.map((d) => (
              <div key={d.name}>
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-text">{d.name}</span>
                  <div className="flex items-center gap-2 tabular-nums">
                    {d.weak > 0 && <span className="text-red">待补 {d.weak}</span>}
                    <span className="font-semibold text-text">{d.score}/100</span>
                  </div>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/10">
                  <div className={cn("h-full rounded-full", d.tone)} style={{ width: `${d.score}%` }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-4">
        <div className="rounded-xl border border-border/70 bg-card/85 p-4">
          <div className="text-sm font-semibold text-text">高频表达习惯</div>
          <div className="mt-3 rounded-lg border border-primary/25 bg-primary/[0.04] p-3.5">
            <div className="text-sm font-medium leading-6 text-text">
              面对高并发架构追问时，容易直接给组件方案，跳过容量估算与 SLA 前提条件。
            </div>
            <div className="mt-2 text-xs text-dim">问题拆解 · 出现 4 次 · 最近 04-12 简历模拟</div>
          </div>
        </div>

        <div className="flex-1 rounded-xl border border-border/70 bg-card/85 p-4">
          <div className="flex items-center justify-between text-sm font-semibold text-text">
            <span className="inline-flex items-center gap-1.5">
              <TrendingUp size={15} className="text-primary" />
              近 6 场评分变化
            </span>
            <span className="text-xs font-normal text-dim">5.8 → 8.1</span>
          </div>
          <svg viewBox="0 0 360 110" className="mt-4 h-28 w-full" aria-hidden="true">
            <line x1="0" y1="25" x2="360" y2="25" stroke="rgba(255,255,255,0.07)" />
            <line x1="0" y1="60" x2="360" y2="60" stroke="rgba(255,255,255,0.07)" />
            <line x1="0" y1="95" x2="360" y2="95" stroke="rgba(255,255,255,0.07)" />
            <path
              d="M12 82 L78 72 L144 64 L210 50 L276 38 L344 22"
              fill="none"
              stroke="#f59e0b"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {[
              [12, 82], [78, 72], [144, 64], [210, 50], [276, 38], [344, 22],
            ].map(([cx, cy], idx) => (
              <circle key={idx} cx={cx} cy={cy} r="4" fill="#f59e0b" stroke="#151519" strokeWidth="2" />
            ))}
          </svg>
        </div>
      </div>
    </div>
  );
}

function CopilotPreviewSurface() {
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="flex flex-col rounded-xl border border-border/70 bg-card/85">
        <div className="flex items-center justify-between border-b border-border/60 px-4 py-3 text-xs">
          <span className="font-semibold text-text">实时双路转写</span>
          <span className="inline-flex items-center gap-1.5 text-green">
            <span className="h-1.5 w-1.5 rounded-full bg-green" />
            系统音频 + 麦克风已采集
          </span>
        </div>
        <div className="space-y-3 p-4 text-sm">
          <div className="max-w-[90%] rounded-xl border border-border/70 bg-bg px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-dim">面试官</div>
            <p className="mt-1 leading-6 text-text">
              如果大促期间读请求突然翻倍，数据库 CPU 打满，你会优先排查和动哪一层？
            </p>
          </div>
          <div className="ml-auto max-w-[88%] rounded-xl border border-primary/25 bg-primary/10 px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-primary">我</div>
            <p className="mt-1 leading-6 text-text">
              先看监控定位是慢 SQL 还是热点 key 击穿缓存，优先止血保核心链路，再决定扩容或加本地缓存…
            </p>
          </div>
          <div className="max-w-[90%] rounded-xl border border-border/70 bg-bg px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-dim">面试官</div>
            <p className="mt-1 leading-6 text-text">
              假设就是热点 key 失效触发回源，单靠分布式锁会遇到什么问题？
            </p>
          </div>
        </div>
      </div>

      <div className="space-y-3.5">
        <div className="rounded-xl border border-primary/30 bg-card/90 p-4">
          <div className="text-xs font-medium text-primary">预测下一步追问</div>
          <div className="mt-1.5 text-sm font-semibold text-text">
            锁竞争雪崩、看门狗续期失败，以及 logical expire / singleflight 的取舍
          </div>
        </div>

        <div className="rounded-xl border border-border/70 bg-card/90 p-4">
          <div className="text-xs font-medium text-green">建议回答骨架</div>
          <ul className="mt-2.5 space-y-2 text-sm leading-6 text-dim">
            <li className="flex gap-2">
              <span className="text-green">1.</span>
              <span>点出痛点：大量请求阻塞等锁会拖垮工作线程，甚至触发上游重试放大流量。</span>
            </li>
            <li className="flex gap-2">
              <span className="text-green">2.</span>
              <span>给分层解法：进程内用 singleflight 合并回源，跨节点用逻辑过期异步刷新。</span>
            </li>
            <li className="flex gap-2">
              <span className="text-green">3.</span>
              <span>补工程兜底：设置回源超时与旧值降级开关，避免 DB 拖死整个实例。</span>
            </li>
          </ul>
        </div>

        <div className="rounded-xl border border-red/25 bg-red/[0.06] p-4">
          <div className="flex items-center gap-1.5 text-xs font-medium text-red">
            <ShieldAlert size={13} />
            高危路径提醒（来自历史画像）
          </div>
          <p className="mt-1.5 text-xs leading-6 text-dim">
            你在 04-08 专项训练中漏掉了「未拿到锁的请求返回旧数据还是快速降级」，这次可以顺手讲清。
          </p>
        </div>
      </div>
    </div>
  );
}

function JobPrepPreviewSurface() {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="rounded-xl border border-border/70 bg-card/85 p-4 md:p-5">
        <div className="text-sm font-semibold text-text">后端研发工程师 · 交易核心组</div>
        <p className="mt-2 text-xs leading-6 text-dim">
          岗位核心在高并发订单链路治理与稳定性建设；你的异步削峰项目高度对位，但分布式一致性细节需要补齐。
        </p>

        <div className="mt-4 space-y-2.5">
          {[
            { area: "高并发缓存一致性与削峰", priority: "高优", cls: "bg-red/15 text-red" },
            { area: "MySQL 事务隔离与慢查询排障", priority: "高优", cls: "bg-red/15 text-red" },
            { area: "服务治理与灰度发布回滚", priority: "中优", cls: "bg-info/15 text-info" },
          ].map((item) => (
            <div key={item.area} className="flex items-center justify-between rounded-lg border border-border/70 bg-bg px-3.5 py-2.5 text-sm">
              <span className="text-text">{item.area}</span>
              <span className={cn("rounded px-2 py-0.5 text-xs font-medium", item.cls)}>{item.priority}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="flex flex-col justify-between gap-4 rounded-xl border border-border/70 bg-card/85 p-4 md:p-5">
        <div>
          <div className="text-sm font-semibold text-text">简历对位与优先补强</div>
          <div className="mt-3 space-y-2.5 text-xs leading-6">
            <div className="rounded-lg border border-green/25 bg-green/[0.06] px-3.5 py-2.5">
              <div className="font-medium text-green">优先拿来讲的经历</div>
              <div className="mt-1 text-dim">订单中心压测与队列削峰改造 —— 量化 QPS 提升与降级指标，直击岗位核心要求。</div>
            </div>
            <div className="rounded-lg border border-red/25 bg-red/[0.06] px-3.5 py-2.5">
              <div className="font-medium text-red">面试前优先补强</div>
              <div className="mt-1 text-dim">结合上次复盘薄弱点，先补齐「消息最终一致性对账」和「分库分表路由键选择」两题。</div>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between rounded-lg border border-border/70 bg-bg px-3.5 py-2.5 text-xs text-dim">
          <span>已生成 8 道高概率定向追问</span>
          <span className="font-medium text-primary">训练完成后自动写回画像</span>
        </div>
      </div>
    </div>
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
