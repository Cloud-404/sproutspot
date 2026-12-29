"use client";

import React, { createContext, useContext, useEffect, useState, useCallback } from "react";
import { SessionData } from "@/lib/auth";

interface RegisterFormData {
  name: string;
  username: string;
  email: string;
  phone: string;
  password: string;
  termsAccepted: boolean;
  privacyAccepted: boolean;
}

interface AuthContextType {
  user: SessionData | null;
  isLoading: boolean;
  login: (identifier: string, password: string) => Promise<{ success: boolean; user?: SessionData; error?: string }>;
  quickLogin: (role: "customer" | "admin" | "delivery") => Promise<{ success: boolean; error?: string }>;
  register: (data: RegisterFormData) => Promise<{ success: boolean; error?: string; field?: string }>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const AUTH_SYNC_KEY = "tss_auth_sync";

function broadcastAuthChange() {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(AUTH_SYNC_KEY, String(Date.now()));
    }
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<SessionData | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const fetchCurrentUser = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/me", { cache: "no-store" });
      if (!res.ok) {
        setUser(null);
        return;
      }
      const data = await res.json();
      if (data.authenticated && data.user && ["customer", "admin", "delivery"].includes(data.user.role)) {
        setUser(data.user);
      } else {
        setUser(null);
      }
    } catch (err) {
      console.error("Auth check failed:", err);
      setUser(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCurrentUser();

    // Sync session state across browser tabs (stores timestamp only — never roles or tokens)
    const handleStorage = (e: StorageEvent) => {
      if (e.key === AUTH_SYNC_KEY) {
        fetchCurrentUser();
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        fetchCurrentUser();
      }
    };

    window.addEventListener("storage", handleStorage);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("storage", handleStorage);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [fetchCurrentUser]);

  const login = async (identifier: string, password: string) => {
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        return { success: false, error: data.error || "Login failed" };
      }
      setUser(data.user);
      broadcastAuthChange();
      return { success: true, user: data.user };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Network error";
      return { success: false, error: msg };
    }
  };

  const quickLogin = async (role: "customer" | "admin" | "delivery") => {
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ demoRole: role }),
      });
      const data = await res.json();
      if (!res.ok) {
        return { success: false, error: data.error || "Quick login failed" };
      }
      setUser(data.user);
      return { success: true, user: data.user };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Network error";
      return { success: false, error: msg };
    }
  };

  const register = async (formData: RegisterFormData) => {
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });
      const data = await res.json();
      if (!res.ok) {
        return { success: false, error: data.error || "Registration failed", field: data.field };
      }
      if (data.sessionCreated === false) {
        return {
          success: false,
          error: data.message || "Account created. Please sign in to continue.",
        };
      }
      setUser(data.user);
      broadcastAuthChange();
      return { success: true, user: data.user };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Network error";
      return { success: false, error: msg };
    }
  };

  const logout = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch (err) {
      console.error("Logout error:", err);
    } finally {
      setUser(null);
      broadcastAuthChange();
      window.location.href = "/";
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        login,
        quickLogin,
        register,
        logout,
        refreshUser: fetchCurrentUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
