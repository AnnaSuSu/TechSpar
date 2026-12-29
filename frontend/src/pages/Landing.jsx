import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  ArrowUpRight,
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

const SPONSOR_URL = "https://ifdian.net/a/techspar";
const REPO_URL = "https://github.com/AnnaSuSu/TechSpar";
const RELEASES_URL = "https://github.com/AnnaSuSu/TechSpar/releases/latest";

const LOOP_MODULES = [
  {
    key: "drill",
    step: "01",
    icon: BookOpen,
    title: "专项训练",
    headline: "集中补薄弱点",
    desc: "围绕单一技术领域持续训练，系统优先从历史错因与低掌握度考点出题，按遗忘曲线安排重练。",
    reads: ["主题掌握度", "历史错因", "到期复习点"],
    preview: [
      { label: "画像读取", tone: "text-primary", text: "RAG 评估链路连续两次失分（掌握度 54/100）" },
      { label: "本轮出题", tone: "text-green", text: "重点追问召回率指标、重排策略与离线评估集设计" },
      { label: "写回记忆", tone: "text-text", text: "更新考点掌握度，重新计算下一次 SM-2 复习时间" },
    ],
    writeback: ["主题掌握度", "新错因", "复习调度"],
    chipClass: "bg-primary/12 text-primary",
    iconClass: "bg-primary/12 text-primary",
    accentBorder: "border-primary/45",
    accentText: "text-primary",
    nodeClass: "left-[3%] top-[14%] w-[166px]",
    spokeEnd: { x: 78, y: 168 },
  },
  {
    key: "resume",
    step: "02",
    icon: FileText,
    title: "简历面试",
    headline: "围绕真实经历深挖",
    desc: "从自我介绍到项目深挖逐层追问，记录你的技术深度缺口、项目叙事结构与高频表达习惯。",
    reads: ["简历原文", "项目上下文", "历史表达问题"],
    preview: [
      { label: "面试官", tone: "text-text", text: "你在订单异步削峰这段，具体怎么保证消费幂等？" },
      { label: "观察", tone: "text-primary", text: "方案结论清晰，但缺少异常重试与死信队列细节" },
      { label: "写回记忆", tone: "text-green", text: "沉淀项目深挖短板与表达维度评分" },
    ],
    writeback: ["项目深度", "表达习惯", "四维评分"],
    chipClass: "bg-green/12 text-green",
    iconClass: "bg-green/12 text-green",
    accentBorder: "border-green/45",
    accentText: "text-green",
    nodeClass: "left-1/2 top-[2%] w-[166px] -translate-x-1/2",
    spokeEnd: { x: 220, y: 134 },
  },
  {
    key: "job-prep",
    step: "03",
    icon: BriefcaseBusiness,
    title: "JD 备面",
    headline: "按岗位拆解高危题",
    desc: "输入目标岗位 JD 后，对照简历经历和长期画像拆出岗位核心考察点、可打亮点与优先补强项。",
    reads: ["目标岗位 JD", "简历经历", "长期画像"],
    preview: [
      { label: "岗位拆解", tone: "text-info", text: "高优考察：分布式事务、缓存一致性、线上排障" },
      { label: "对位分析", tone: "text-primary", text: "简历高并发项目匹配度高，缓存雪崩兜底需补强" },
      { label: "写回记忆", tone: "text-text", text: "生成定向题集与待验证的风险预测项" },
    ],
    writeback: ["岗位风险", "优先补强项", "定向题集"],
    chipClass: "bg-info/12 text-info",
    iconClass: "bg-info/12 text-info",
    accentBorder: "border-info/45",
    accentText: "text-info",
    nodeClass: "right-[3%] top-[14%] w-[166px]",
    spokeEnd: { x: 362, y: 172 },
  },
  {
    key: "copilot",
    step: "04",
    icon: Brain,
    title: "实时 Copilot",
    headline: "实战中预测追问",
    desc: "桌面端双路采集面试官与你的发言，实时转写、预测下一步追问方向，并结合画像提醒高危坑位。",
    reads: ["双路实时转写", "岗位策略树", "历史薄弱点"],
    preview: [
      { label: "面试官", tone: "text-teal", text: "如果线上流量翻倍，你会优先动哪一层架构？" },
      { label: "追问预测", tone: "text-primary", text: "下一步大概率深挖容量评估、缓存击穿与降级开关" },
      { label: "回答要点", tone: "text-green", text: "先给瓶颈排查顺序，再补 P99 监控与无损回滚" },
    ],
    writeback: ["真实对话", "追问路径", "实战偏差"],
    chipClass: "bg-teal/12 text-teal",
    iconClass: "bg-teal/12 text-teal",
    accentBorder: "border-teal/45",
    accentText: "text-teal",
    nodeClass: "right-[4%] bottom-[16%] w-[174px]",
    spokeEnd: { x: 340, y: 432 },
  },
  {
    key: "recording",
    step: "05",
    icon: Mic,
    title: "录音复盘",
    headline: "把实战失误写回画像",
    desc: "真实面试结束后，导入录音或转写稿拆成结构化 Q&A，定位失分原因并反哺到下一轮专项训练。",
    reads: ["面试录音", "转写文本", "既有薄弱点"],
    preview: [
      { label: "结构化", tone: "text-orange", text: "自动切分 9 组问答，标出 3 道低分追问节点" },
      { label: "失分定位", tone: "text-primary", text: "分布式锁续期失败后的兜底方案未展开说明" },
      { label: "写回记忆", tone: "text-green", text: "新增薄弱点并加入下次专项训练与 Copilot 预警" },
    ],
    writeback: ["失误模式", "表达问题", "下轮重点"],
    chipClass: "bg-orange/12 text-orange",
    iconClass: "bg-orange/12 text-orange",
    accentBorder: "border-orange/45",
    accentText: "text-orange",
    nodeClass: "left-[6%] bottom-[8%] w-[166px]",
    spokeEnd: { x: 116, y: 500 },
  },
];

const STORY_WORDS = [
  {
    key: "remember",
    word: "练完不忘",
    desc: "每一轮的得分、错因与表达习惯，都会沉淀进同一套长期画像，随训练持续累积。",
    img: storyRemember,
  },
  {
    key: "adapt",
    word: "越练越懂",
    desc: "下一轮开始前，系统先读你的薄弱点与掌握度，再决定追问什么、优先补什么。",
    img: storyAdapt,
  },
  {
    key: "companion",
    word: "实战陪跑",
    desc: "进入真实面试，桌面端 Copilot 沿着岗位高危路径预测追问，把准备直接带进现场。",
    img: storyCompanion,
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
  // 开场视频只播一遍：先留在深色底上，首帧解码后淡入；播完或出错回落静帧；reduced-motion 直接出静帧。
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
            ? "border-border/40 bg-bg/80 backdrop-blur-md"
            : "border-transparent bg-transparent",
        )}
      >
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6 md:px-10">
          <div className="flex min-w-0 items-center gap-2.5">
            <Logo className="h-7 w-7 shrink-0 rounded-lg" />
            <span className="text-lg font-display font-bold leading-none">TechSpar</span>
          </div>

          <nav aria-label="页面导航" className="hidden items-center gap-7 text-sm text-dim md:flex">
            <button type="button" onClick={() => scrollTo("loop")} className="transition-colors hover:text-text">
              闭环机制
            </button>
            <button type="button" onClick={() => scrollTo("preview")} className="transition-colors hover:text-text">
              界面预览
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
        <section className="relative -mt-[64px] flex min-h-screen flex-col overflow-hidden border-b border-border/50">
          <div className="absolute inset-0 bg-bg">
            <img
              src={heroArt}
              alt=""
              className={cn(
                "h-full w-full object-cover object-center transition-opacity duration-700",
                showHeroVideo && !heroVideoDone ? "opacity-0" : "opacity-100"
              )}
            />
            {showHeroVideo && (
              <video
                className={cn(
                  "absolute inset-0 h-full w-full object-cover object-center transition-opacity duration-700",
                  heroVideoReady && !heroVideoDone ? "opacity-100" : "opacity-0"
                )}
                autoPlay
                muted
                playsInline
                preload="auto"
                onLoadedData={() => setHeroVideoReady(true)}
                onEnded={() => setHeroVideoDone(true)}
                onError={() => setHeroVideoDone(true)}
              >
                <source src={heroIntro} type="video/mp4" />
              </video>
            )}
            <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(9,9,11,0.22)_0%,rgba(9,9,11,0.1)_45%,rgba(9,9,11,0.56)_100%)]" />
            <div className="absolute inset-0 bg-gradient-to-t from-bg via-bg/35 to-bg/20" />
          </div>

          <div className="relative z-10 mx-auto flex max-w-4xl flex-1 flex-col items-center justify-end px-6 pt-[72px] pb-12 text-center">
            <h1 className="text-4xl font-serif font-bold leading-tight tracking-normal md:text-5xl lg:text-6xl md:leading-[1.15] animate-fade-in-up">
              把技术面试做成
              <span className="mt-3 block text-primary">
                一条持续进化的闭环
              </span>
            </h1>

            <p className="mt-8 max-w-xl text-base leading-8 tracking-[0.03em] text-dim md:text-lg animate-fade-in-up [animation-delay:0.1s]">
              训练、实战与复盘共用同一套长期记忆，<span className="font-medium text-text">越练越懂你</span>。
            </p>

            <div className="mt-10 flex flex-col items-center gap-4 sm:flex-row animate-fade-in-up [animation-delay:0.18s]">
              <Button variant="default" size="lg" onClick={() => navigate("/login")}>
                {landingOverrides?.heroCtaLabel || "在线体验"}
                <ArrowRight size={16} />
              </Button>
              <button
                type="button"
                onClick={() => scrollTo("loop")}
                className="inline-flex items-center gap-1.5 px-2 py-2 text-sm font-medium text-dim transition-colors hover:text-text"
              >
                看闭环怎么运转
                <ArrowRight size={14} />
              </button>
            </div>
          </div>

          <div className="relative z-10 flex justify-center pb-9 animate-fade-in [animation-delay:0.4s]">
            <button
              type="button"
              onClick={() => scrollTo("story")}
              className="flex flex-col items-center gap-1 text-xs tracking-[0.26em] text-dim/80 transition-colors hover:text-text"
            >
              继续浏览
              <ChevronDown size={15} />
            </button>
          </div>
        </section>

        <StoryScreens />

        <section id="loop" ref={loopRef} className="scroll-reveal border-t border-border/40 px-6 py-20 md:px-10 md:py-28">
          <div className="mx-auto max-w-7xl">
            <div className="reveal-item" style={revealStyle(0.04)}>
              <SectionHeading
                label="闭环机制"
                title="五个环节共用同一套长期记忆"
                desc="每一次训练、备面、实战与复盘都会先读取既有画像，再把新暴露的薄弱点与表现写回系统。"
              />
            </div>

            <div className="reveal-item mt-10" style={revealStyle(0.1)}>
              <LoopVisual />
            </div>
          </div>
        </section>

        <section id="preview" ref={previewRef} className="scroll-reveal border-t border-border/50 px-6 py-20 md:px-10 md:py-28">
          <div className="mx-auto max-w-7xl">
            <div className="reveal-item" style={revealStyle(0.04)}>
              <SectionHeading
                label="界面预览"
                title="进入工作台后，信息这样为你服务"
                desc="聚焦复盘证据、追问预测与岗位对位，每一次练习的结果都能在下一场派上用场。"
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

                    <div className="mt-6 pt-4 border-t border-border/50">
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
      style={{ height: `${STORY_WORDS.length * 88}vh` }}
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
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(9,9,11,0.52)_0%,rgba(9,9,11,0.38)_50%,rgba(9,9,11,0.82)_100%)]" />
        <div className="absolute inset-0 bg-gradient-to-b from-bg/75 via-transparent to-bg/80" />

        <div className="relative w-full px-6 text-center">
          <div className="text-sm font-medium text-primary">长期记忆驱动</div>

          <div className="relative mx-auto mt-6 h-60 w-full max-w-3xl md:h-68">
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
                      style={{ "--char-delay": index === active ? `${charIndex * 80}ms` : "0ms" }}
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
                  index === active ? "w-8 bg-primary" : "w-3 bg-white/25"
                )}
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/* ── 交互闭环图：去掉永动漂浮与假打字机，突出节点切换与数据写回 ── */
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
      </div>

      <div className="relative hidden h-[680px] md:block">
        <div className="absolute inset-0 rounded-2xl border border-border/75 bg-card/75" />
        <div className="absolute inset-y-6 left-6 right-[37%] rounded-xl border border-border/50 bg-bg/55" />

        <div className="absolute inset-y-6 left-6 right-[37%]">
          <svg
            viewBox="0 0 440 620"
            className="absolute inset-0 h-full w-full"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
          >
            <circle cx="220" cy="310" r="176" stroke="rgba(255,255,255,0.09)" strokeWidth="1.2" strokeDasharray="6 10" />
            <circle cx="220" cy="310" r="136" stroke="rgba(245,158,11,0.1)" strokeWidth="1" />
            {LOOP_MODULES.map((mod) => {
              const isSelected = mod.key === activeKey;
              return (
                <line
                  key={mod.key}
                  x1="220"
                  y1="310"
                  x2={mod.spokeEnd.x}
                  y2={mod.spokeEnd.y}
                  stroke={isSelected ? "rgba(245,158,11,0.45)" : "rgba(255,255,255,0.07)"}
                  strokeWidth={isSelected ? 1.8 : 1}
                />
              );
            })}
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

          <div className="absolute left-1/2 top-1/2 z-10 w-[216px] -translate-x-1/2 -translate-y-1/2">
            <CenterMemoryCard activeModule={activeModule} />
          </div>
        </div>

        <div className="absolute bottom-10 left-6 right-[37%] flex justify-center">
          <div className="rounded-full border border-border/70 bg-bg/90 px-4 py-1.5 text-xs text-dim">
            训练 → 评估 → 画像更新 → 下一轮更精准
          </div>
        </div>

        <div className="absolute bottom-6 right-6 top-6 w-[33%]">
          <div key={activeModule.key} className="panel-fade-in h-full">
            <DetailPanel module={activeModule} />
          </div>
        </div>
      </div>
    </div>
  );
}

function LoopNode({ item, active, onSelect, className, mobile = false }) {
  const Icon = item.icon;

  return (
    <button
      type="button"
      onClick={() => onSelect(item.key)}
      onFocus={() => onSelect(item.key)}
      onMouseEnter={mobile ? undefined : () => onSelect(item.key)}
      className={cn(
        "border text-left transition-colors duration-200",
        mobile
          ? "rounded-xl bg-card p-3"
          : "absolute z-20 rounded-xl bg-card/95 p-3.5",
        active
          ? cn("bg-card shadow-md", item.accentBorder)
          : "border-border/75 opacity-85 hover:border-border hover:opacity-100",
        className
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className={cn("flex h-9 w-9 items-center justify-center rounded-lg", item.iconClass)}>
          <Icon size={17} />
        </div>
        <span className="text-[11px] font-medium tabular-nums text-dim">{item.step}</span>
      </div>

      <div className="mt-3">
        <div className={cn("text-sm font-semibold", active ? item.accentText : "text-text")}>{item.title}</div>
        <div className="mt-0.5 text-xs text-dim">{item.headline}</div>
      </div>
    </button>
  );
}

function DetailPanel({ module, compact = false }) {
  const Icon = module.icon;

  return (
    <Card className="h-full rounded-xl border-border/80 bg-card">
      <CardContent className={cn("flex h-full flex-col p-5 md:p-6", compact && "p-4")}>
        <div className="flex items-center justify-between gap-2 text-xs text-dim">
          <span className={cn("font-medium tabular-nums", module.accentText)}>
            {module.step} / 05
          </span>
          <span>点击节点切换环节</span>
        </div>

        <div className="mt-4 flex items-start gap-3.5">
          <div className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-xl", module.iconClass)}>
            <Icon size={19} />
          </div>
          <div>
            <div className="text-xl font-display font-bold tracking-tight">{module.title}</div>
            <div className="mt-0.5 text-sm text-dim">{module.headline}</div>
          </div>
        </div>

        <p className="mt-4 text-sm leading-6 text-dim">{module.desc}</p>

        <div className="mt-5">
          <div className="text-xs font-medium text-dim">读取上下文</div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {module.reads.map((tag) => (
              <span key={tag} className="rounded-md border border-border/75 bg-bg px-2.5 py-1 text-xs text-dim">
                {tag}
              </span>
            ))}
          </div>
        </div>

        <div className="mt-5 rounded-xl border border-border/75 bg-bg/80 p-4">
          <div className="text-xs font-medium text-dim">数据流示例</div>
          <div className="mt-3 space-y-2.5 text-xs leading-6">
            {module.preview.map((line) => (
              <div key={line.label} className="flex items-start gap-2">
                <span className={cn("shrink-0 font-medium", line.tone)}>{line.label}</span>
                <span className="text-dim">{line.text}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-auto pt-5">
          <div className="text-xs font-medium text-dim">写回长期记忆</div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {module.writeback.map((tag) => (
              <span key={tag} className={cn("rounded-md px-2.5 py-1 text-xs font-medium", module.chipClass)}>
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
    <Card className="rounded-xl border-primary/25 bg-card">
      <CardContent className="p-4">
        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-primary">
          <Repeat size={12} />
          长期记忆引擎
        </div>

        <h3 className={cn("mt-2 font-display font-bold tracking-tight text-text", mobile ? "text-base" : "text-sm")}>
          统一保存三层面试轨迹
        </h3>

        <div className="mt-3 space-y-1.5 text-xs">
          {[
            { name: "当前场景", hint: "简历 · JD · 对话" },
            { name: "主题掌握度", hint: "得分 · 遗漏 · SM-2" },
            { name: "长期画像", hint: "弱点 · 表达 · 规律" },
          ].map((layer) => (
            <div
              key={layer.name}
              className="flex items-center justify-between gap-2 rounded-lg border border-border/75 bg-bg/85 px-2.5 py-1.5"
            >
              <span className="font-medium text-text">{layer.name}</span>
              <span className="text-[11px] text-dim">{layer.hint}</span>
            </div>
          ))}
        </div>

        <div className="mt-3 rounded-lg border border-border/70 bg-bg/85 px-2.5 py-2">
          <div className="text-[11px] text-dim">当前联动环节</div>
          <div className="mt-1 flex items-center gap-2">
            <div className={cn("flex h-6 w-6 items-center justify-center rounded-md", activeModule.iconClass)}>
              <ActiveIcon size={12} />
            </div>
            <span className={cn("text-xs font-semibold", activeModule.accentText)}>{activeModule.title}</span>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

/* ── 真实工作台预览：与深色界面同源，取代割裂的拍立得墙 ── */
function ProductShowcase() {
  const [activeTab, setActiveTab] = useState("profile");
  const current = PREVIEW_TABS.find((tab) => tab.key === activeTab) || PREVIEW_TABS[0];

  return (
    <div>
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div
          role="tablist"
          aria-label="工作台场景预览"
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
        <div className="flex items-center justify-between border-b border-border/60 bg-card/70 px-4 py-3 text-xs text-dim">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
            <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
            <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
            <span className="ml-2 font-medium text-text/90">TechSpar · {current.label}</span>
          </div>
          <span className="hidden sm:inline">示例数据示意</span>
        </div>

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
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-text">识别到的高频表达模式</span>
            <span className="text-xs text-dim">跨场次沉淀</span>
          </div>
          <div className="mt-3 rounded-lg border border-primary/25 bg-primary/[0.04] p-3.5">
            <div className="text-sm font-medium leading-6 text-text">
              面对高并发架构追问时，容易直接给组件方案，跳过容量估算与 SLA 前提条件。
            </div>
            <div className="mt-2 text-xs text-dim">推导维度 · 出现 4 次 · 最近出现在 04-12 简历模拟</div>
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
        <div className="flex items-center justify-between gap-2">
          <div className="text-sm font-semibold text-text">某大厂 · 后端研发工程师</div>
          <span className="rounded-md bg-info/15 px-2 py-0.5 text-xs font-medium text-info">JD + 简历联动</span>
        </div>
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
    <div className="max-w-3xl">
      <div className="text-xs font-semibold text-primary">{label}</div>
      <h2 className="mt-2.5 font-serif text-2xl font-bold tracking-normal text-text md:text-4xl">{title}</h2>
      <p className="mt-3.5 text-sm leading-7 text-dim md:text-base">{desc}</p>
    </div>
  );
}
