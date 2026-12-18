'use client';

import Link from 'next/link';

import React from 'react';
import {
  ArrowUpRight,
  Sun,
  Moon,
  Laptop,
  LogOut,
  KeyRound,
  Menu,
  MonitorSmartphone,
} from 'lucide-react';
import { CommandPalette } from './command-palette';
import { NotificationsBell } from './notifications-bell';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Avatar, AvatarFallback } from './ui/avatar';
import { useTheme } from './theme-provider';
import { useAuth } from '@/lib/auth';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

function userInitials(name: string): string {
  return (
    name
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || '')
      .join('') || 'U'
  );
}

export function Header({ onMenuClick }: { onMenuClick?: () => void } = {}) {
  const { setTheme, resolvedTheme } = useTheme();
  const { user, logout, logoutAll } = useAuth();

  return (
    <header className="h-14 border-b border-border bg-card/80 backdrop-blur-md px-4 md:px-6 flex items-center justify-between sticky top-0 z-20 transition-colors">
      {/* Left: mobile menu toggle (below md) + global search (⌘K command palette) */}
      <div className="flex items-center gap-3 md:gap-6">
        <button
          type="button"
          onClick={onMenuClick}
          aria-label="Open navigation menu"
          className="md:hidden flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors"
        >
          <Menu className="h-5 w-5" />
        </button>
        <CommandPalette />
      </div>

      {/* Right: Telemetry, Theme Toggle & User */}
      <div className="flex items-center gap-3">
        <Badge
          variant="outline"
          className="gap-1.5 py-1 px-2.5 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 text-xs font-semibold"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
          <span>Cluster Active</span>
        </Badge>

        <a href="http://localhost:4000/docs" target="_blank" rel="noopener noreferrer">
          <Button variant="outline" size="sm" className="gap-1.5 text-xs h-8 font-medium">
            <span>OpenAPI 3.0</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-muted-foreground" />
          </Button>
        </a>

        {/* Theme Mode Switcher */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground hover:text-foreground"
            >
              {resolvedTheme === 'dark' ? (
                <Moon className="w-4 h-4" />
              ) : (
                <Sun className="w-4 h-4 text-amber-500" />
              )}
              <span className="sr-only">Toggle theme</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="text-xs">
            <DropdownMenuItem onClick={() => setTheme('light')} className="cursor-pointer gap-2">
              <Sun className="w-3.5 h-3.5 text-amber-500" />
              <span>Light Mode</span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setTheme('dark')} className="cursor-pointer gap-2">
              <Moon className="w-3.5 h-3.5" />
              <span>Dark Mode</span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setTheme('system')} className="cursor-pointer gap-2">
              <Laptop className="w-3.5 h-3.5 text-muted-foreground" />
              <span>System Default</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {user && <NotificationsBell />}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              aria-label="Account menu"
              className="flex items-center gap-2.5 pl-3 border-l border-border cursor-pointer"
            >
              <Avatar className="h-8 w-8 border border-border">
                <AvatarFallback className="bg-primary/10 text-primary font-bold text-xs">
                  {user ? userInitials(user.fullName) : 'U'}
                </AvatarFallback>
              </Avatar>
              <div className="hidden lg:block text-left">
                <p className="text-xs font-semibold text-foreground leading-tight">
                  {user?.fullName ?? 'Account'}
                </p>
                <p className="text-[10px] text-muted-foreground">
                  {user?.roles?.[0] ?? 'Signed in'}
                </p>
              </div>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="text-xs w-56">
            {user && (
              <div className="px-2 py-1.5 border-b border-border/60 mb-1">
                <p className="text-xs font-semibold text-foreground">{user.fullName}</p>
                <p className="text-[10px] text-muted-foreground">{user.email}</p>
              </div>
            )}
            <DropdownMenuItem asChild className="cursor-pointer gap-2">
              <Link href="/account/security">
                <KeyRound className="w-3.5 h-3.5" />
                <span>Two-step sign-in</span>
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild className="cursor-pointer gap-2">
              <Link href="/account/sessions">
                <Laptop className="w-3.5 h-3.5" />
                <span>Your sessions</span>
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => void logoutAll()}
              className="cursor-pointer gap-2"
              title="Ends every session of your account, on all browsers and devices"
            >
              <MonitorSmartphone className="w-3.5 h-3.5" />
              <span>Sign out on all devices</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => void logout()}
              className="cursor-pointer gap-2 text-red-500"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign out</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
