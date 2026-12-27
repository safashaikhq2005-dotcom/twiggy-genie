import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api, getToken, setToken, queryClient } from "./queryClient";
import type { User } from "./types";

interface AuthCtx { user: User | null; loading: boolean; signIn: (token: string, u: User) => void; signOut: () => Promise<void>; refresh: () => Promise<void>; setUser: (u: User) => void }
const Ctx = createContext<AuthCtx>(null as any);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = async () => {
    if (!getToken()) { setUser(null); setLoading(false); return; }
    try { setUser(await api<User>("GET", "/api/me")); } catch { setToken(null); setUser(null); }
    setLoading(false);
  };
  useEffect(() => { refresh(); }, []);
  const signIn = (t: string, u: User) => { setToken(t); setUser(u); queryClient.clear(); };
  const signOut = async () => { try { await api("POST", "/api/auth/logout"); } catch {} setToken(null); setUser(null); queryClient.clear(); };
  return <Ctx.Provider value={{ user, loading, signIn, signOut, refresh, setUser }}>{children}</Ctx.Provider>;
}
export const useAuth = () => useContext(Ctx);
