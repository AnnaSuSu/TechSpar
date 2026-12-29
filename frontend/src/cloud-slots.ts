import type { ComponentType } from "react";

export interface LandingStartModeOverride {
  key: "web" | "desktop" | "self-host";
  tag?: string;
  title?: string;
  desc?: string;
  actionLabel?: string;
  internalTo?: string;
  href?: string;
}

export interface LandingCopyOverrides {
  sponsorLabel?: string;
  heroCtaLabel?: string;
  startTitle?: string;
  startDesc?: string;
  startModes?: readonly LandingStartModeOverride[];
  closingDesc?: string;
  closingPrimaryLabel?: string;
  footerStartLabel?: string;
  footerSponsorLabel?: string;
}

export interface ExtraRoute {
  path: string;
  Component: ComponentType;
}

export interface SidebarFeedbackSlotProps {
  collapsed: boolean;
  itemClass: string;
  onNavigate: () => void;
}

/**
 * 部署方可选注入的前端扩展点。
 *
 * 社区版默认指向本文件的空实现；托管版在 Vite 构建时通过
 * `TECHSPAR_CLOUD_WEB_ENTRY` 将 `@cloud-extension` 指向私有扩展入口。
 */
export interface FrontendExtension {
  hosted: boolean;
  bootstrap?: () => void;
  SidebarFooter?: ComponentType<{ collapsed: boolean }>;
  SidebarFeedback?: ComponentType<SidebarFeedbackSlotProps>;
  extraRoutes?: readonly ExtraRoute[];
  landing?: LandingCopyOverrides;
}

export const frontendExtension: FrontendExtension = {
  hosted: false,
};
