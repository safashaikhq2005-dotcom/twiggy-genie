import { Switch, Route, Router } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";
import { AuthProvider, useAuth } from "@/lib/auth";
import AuthPage from "@/pages/Auth";
import Home from "@/pages/Home";
import RestaurantPage from "@/pages/Restaurant";
import { OrdersPage, OrderDetail } from "@/pages/Orders";
import ProfilePage from "@/pages/Profile";
import GroupPage from "@/pages/Group";
import { Shell } from "@/components/twiggy/Shell";
import { Loader2 } from "lucide-react";

function Gate() {
  const { user, loading } = useAuth();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>;
  if (!user) return <AuthPage />;
  return (
    <Shell>
      <Switch>
        <Route path="/" component={Home} />
        <Route path="/r/:id" component={RestaurantPage} />
        <Route path="/orders" component={OrdersPage} />
        <Route path="/orders/:id" component={OrderDetail} />
        <Route path="/profile" component={ProfilePage} />
        <Route path="/group/:code" component={GroupPage} />
        <Route component={NotFound} />
      </Switch>
    </Shell>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AuthProvider>
          <Toaster />
          <Router hook={useHashLocation}>
            <Gate />
          </Router>
        </AuthProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
