"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/use-auth";
import { useTotalUnread } from "@/hooks/use-total-unread";
import { useUnreadNotifications } from "@/hooks/use-unread-notifications";
import {
  Bell,
  Bot,
  Crown,
  GitBranch,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  Settings,
  Shield,
  User,
  UserCog,
  Users,
  UsersRound,
  Workflow,
  X,
  Zap,
  ShoppingBag,
  Package,
  CreditCard,
  Store,
  Layers,
  FolderTree,
  SlidersHorizontal,
  Cloud,
  Ticket,
  Tag,
} from "lucide-react";
import type { AccountRole } from "@/lib/auth/roles";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useTranslations } from "next-intl";

const ROLE_CHIP: Record<
  AccountRole,
  { icon: typeof Crown; labelKey: string; className: string }
> = {
  owner: {
    icon: Crown,
    labelKey: "roleOwner",
    className: "border-amber-500/40 bg-amber-500/10 text-amber-500",
  },
  admin: {
    icon: Shield,
    labelKey: "roleAdmin",
    className: "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  agent: {
    icon: UserCog,
    labelKey: "roleAgent",
    className: "border-border bg-muted text-foreground",
  },
  viewer: {
    icon: User,
    labelKey: "roleViewer",
    className: "border-border bg-card text-muted-foreground",
  },
};

interface NavItem {
  href: string;
  labelKey: string;
  icon: typeof LayoutDashboard;
}

const mainNavItems: NavItem[] = [
  { href: "/dashboard", labelKey: "dashboard", icon: LayoutDashboard },
  { href: "/inbox", labelKey: "inbox", icon: MessageSquare },
  { href: "/contacts", labelKey: "contacts", icon: Users },
  { href: "/pipelines", labelKey: "pipelines", icon: GitBranch },
];

const commerceNavItems: NavItem[] = [
  { href: "/commerce", labelKey: "commerce", icon: ShoppingBag },
  { href: "/orders", labelKey: "orders", icon: Package },
  { href: "/payments", labelKey: "payments", icon: CreditCard },
  { href: "/store", labelKey: "store", icon: Store },
  { href: "/products", labelKey: "products", icon: Layers },
  { href: "/categories", labelKey: "categories", icon: FolderTree },
  { href: "/product-types", labelKey: "productTypes", icon: Tag },
  { href: "/variants", labelKey: "variants", icon: SlidersHorizontal },
  { href: "/coupons", labelKey: "coupons", icon: Ticket },
  { href: "/integrations", labelKey: "integrations", icon: Cloud },
];

const automationNavItems: NavItem[] = [
  { href: "/broadcasts", labelKey: "broadcasts", icon: Radio },
  { href: "/automations", labelKey: "automations", icon: Zap },
  { href: "/flows", labelKey: "flows", icon: Workflow },
  { href: "/agents", labelKey: "aiAgents", icon: Bot },
];

const navItems: NavItem[] = [
  ...mainNavItems,
  ...commerceNavItems,
  ...automationNavItems,
];

const secondaryNavItems: NavItem[] = [
  { href: "/notifications", labelKey: "notifications", icon: Bell },
];

const bottomNavItems: NavItem[] = [
  { href: "/settings", labelKey: "settings", icon: Settings },
];

interface SidebarProps {
  open?: boolean;
  onClose?: () => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

const SIDEBAR_COLLAPSED_KEY = "wacrm.sidebar_collapsed";
const sidebarCollapseListeners = new Set<() => void>();

function subscribeSidebarCollapse(cb: () => void) {
  sidebarCollapseListeners.add(cb);
  return () => {
    sidebarCollapseListeners.delete(cb);
  };
}

function getSidebarCollapseSnapshot(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

export function useSidebarCollapsed(): [boolean, () => void] {
  const collapsed = useSyncExternalStore(
    subscribeSidebarCollapse,
    getSidebarCollapseSnapshot,
    () => false,
  );
  const toggle = useCallback(() => {
    try {
      const next = !getSidebarCollapseSnapshot();
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
      sidebarCollapseListeners.forEach((listener) => listener());
    } catch {
      // Ignore localStorage errors
    }
  }, []);
  return [collapsed, toggle];
}

export function Sidebar({
  open = false,
  onClose,
  collapsed: controlledCollapsed,
  onToggleCollapse,
}: SidebarProps) {
  const t = useTranslations("Sidebar");
  const pathname = usePathname();
  const { profile, profileLoading, account, accountRole } = useAuth();
  const totalUnread = useTotalUnread();
  const unreadNotifications = useUnreadNotifications();

  // Support both controlled collapse (from DashboardShell/Header) and standalone state
  const [storedCollapsed, toggleStoredCollapsed] = useSidebarCollapsed();
  const collapsed = controlledCollapsed ?? storedCollapsed;
  const toggleCollapsed = onToggleCollapse ?? toggleStoredCollapsed;

  const showAccountStrip =
    !profileLoading &&
    !!account?.name &&
    account.name !== profile?.full_name;

  useEffect(() => {
    onClose?.();
  }, [pathname, onClose]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  const renderLink = (item: NavItem) => {
    const isActive =
      pathname === item.href ||
      (item.href !== "/dashboard" && pathname.startsWith(item.href));

    const showUnreadDot =
      item.href === "/inbox" && totalUnread > 0 && !isActive;

    const showNotificationBadge =
      item.href === "/notifications" && unreadNotifications > 0;

    const Icon = item.icon;
    const label = t(item.labelKey as string);

    const content = (
      <Link
        href={item.href}
        prefetch={true}
        className={cn(
          "flex items-center gap-2.5 rounded-md text-[13px] font-medium transition-colors duration-150 relative",
          collapsed
            ? "size-8 justify-center p-0 mx-auto"
            : "w-full px-2.5 py-1.5",
          isActive
            ? "bg-muted text-foreground font-semibold border border-border shadow-2xs"
            : "text-muted-foreground hover:bg-muted/70 hover:text-foreground border border-transparent",
        )}
      >
        <Icon className={cn("size-4 shrink-0 transition-colors", isActive ? "text-primary" : "text-muted-foreground")} />

        {!collapsed && (
          <>
            <span className="flex-1 truncate">{label}</span>
            {showUnreadDot && (
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
            )}
            {showNotificationBadge && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-600 px-1 text-[9px] font-bold text-white shadow-xs">
                {unreadNotifications > 9 ? "9+" : unreadNotifications}
              </span>
            )}
          </>
        )}

        {collapsed && (showUnreadDot || showNotificationBadge) && (
          <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-emerald-500 ring-2 ring-background" />
        )}
      </Link>
    );

    if (collapsed) {
      return (
        <li key={item.href}>
          <Tooltip>
            <TooltipTrigger render={content} />
            <TooltipContent side="right" className="text-xs font-semibold">
              {label}
            </TooltipContent>
          </Tooltip>
        </li>
      );
    }

    return <li key={item.href}>{content}</li>;
  };

  return (
    <TooltipProvider delay={100}>
      {/* Mobile backdrop */}
      <button
        type="button"
        aria-label={t("closeMenu")}
        onClick={onClose}
        className={cn(
          "fixed inset-0 z-40 bg-black/60 backdrop-blur-xs transition-opacity lg:hidden",
          open
            ? "opacity-100 pointer-events-auto"
            : "opacity-0 pointer-events-none",
        )}
      />

      {/* Sidebar container */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex flex-col border-r border-border bg-sidebar text-sidebar-foreground transition-all duration-200 lg:static lg:z-auto",
          collapsed ? "lg:w-12" : "lg:w-56",
          open
            ? "w-64 translate-x-0"
            : "-translate-x-full lg:translate-x-0",
        )}
      >
        {/* Top Section (Mobile close / Desktop collapse toggle) */}
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-2.5">
          {!collapsed ? (
            <>
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Navigation
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={toggleCollapsed}
                  title="Collapse sidebar"
                  aria-label="Collapse sidebar"
                  className="hidden lg:flex size-7 items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                >
                  <PanelLeftClose className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  title="Close menu"
                  aria-label={t("closeMenu")}
                  className="flex lg:hidden size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="size-4" />
                </button>
              </div>
            </>
          ) : (
            <Tooltip>
              <TooltipTrigger render={
                <button
                  type="button"
                  onClick={toggleCollapsed}
                  title="Expand sidebar"
                  aria-label="Expand sidebar"
                  className="flex size-7 items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground transition-colors mx-auto"
                >
                  <PanelLeftOpen className="size-3.5" />
                </button>
              } />
              <TooltipContent side="right" className="text-xs font-medium">
                Expand sidebar
              </TooltipContent>
            </Tooltip>
          )}
        </div>

        {/* Primary Navigation list */}
        <nav className="flex-1 overflow-y-auto px-2 py-3 space-y-1 scrollbar-2px">
          <ul className="space-y-0.5">{mainNavItems.map((item) => renderLink(item))}</ul>

          {/* Commerce & Store Section */}
          <div className="pt-2">
            {!collapsed ? (
              <div className="px-3 pb-1 text-[10px] font-bold tracking-wider uppercase text-muted-foreground/70">
                Commerce & Store
              </div>
            ) : (
              <div className="my-1.5 border-t border-border/50" />
            )}
            <ul className="space-y-0.5">{commerceNavItems.map((item) => renderLink(item))}</ul>
          </div>

          {/* Marketing & Automation Section */}
          <div className="pt-2">
            {!collapsed ? (
              <div className="px-3 pb-1 text-[10px] font-bold tracking-wider uppercase text-muted-foreground/70">
                Marketing & Automation
              </div>
            ) : (
              <div className="my-1.5 border-t border-border/50" />
            )}
            <ul className="space-y-0.5">{automationNavItems.map((item) => renderLink(item))}</ul>
          </div>

          <div className="my-2 border-t border-border/70" />

          <ul className="space-y-0.5">{secondaryNavItems.map((item) => renderLink(item))}</ul>
        </nav>

        {/* Bottom Section: Settings, Collapse Toggle & Account */}
        <div className="shrink-0 border-t border-border p-2 space-y-1">
          <ul className="space-y-0.5">{bottomNavItems.map((item) => renderLink(item))}</ul>

          {/* Desktop collapse/expand footer button */}
          <button
            type="button"
            onClick={toggleCollapsed}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={cn(
              "hidden lg:flex items-center gap-2.5 rounded-md text-[13px] font-medium text-muted-foreground hover:bg-muted/70 hover:text-foreground transition-colors",
              collapsed ? "size-8 justify-center p-0 mx-auto" : "w-full px-2.5 py-1.5",
            )}
          >
            {collapsed ? (
              <PanelLeftOpen className="size-4 shrink-0" />
            ) : (
              <>
                <PanelLeftClose className="size-4 shrink-0" />
                <span className="truncate">Collapse sidebar</span>
              </>
            )}
          </button>

          {/* Account name display (expanded only) */}
          {!collapsed && showAccountStrip && account?.name ? (
            <div className="mt-2 flex items-center gap-2 px-2.5 py-1.5 text-xs text-muted-foreground">
              <UsersRound className="size-4 shrink-0" />
              <span className="truncate font-semibold text-foreground/80" title={account.name}>
                {account.name}
              </span>
              {accountRole ? (
                (() => {
                  const meta = ROLE_CHIP[accountRole];
                  const ChipIcon = meta.icon;
                  return (
                    <span
                      className={`ml-auto inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${meta.className}`}
                    >
                      <ChipIcon className="size-3" />
                      {t(meta.labelKey as string)}
                    </span>
                  );
                })()
              ) : null}
            </div>
          ) : null}
        </div>
      </aside>
    </TooltipProvider>
  );
}
