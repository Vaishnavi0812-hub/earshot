import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { ToastProvider } from "./components/ui";
import Landing from "./pages/Landing";
import "./styles.css";

const Try = lazy(() => import("./pages/Try"));
const Shell = lazy(() => import("./app/Shell"));
const Overview = lazy(() => import("./app/Overview"));
const Practice = lazy(() => import("./app/Practice"));
const History = lazy(() => import("./app/History"));
const CallView = lazy(() => import("./app/CallView"));
const Family = lazy(() => import("./app/Family"));
const System = lazy(() => import("./app/System"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ToastProvider>
      <BrowserRouter>
        <Suspense fallback={<div className="boot" />}>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/try" element={<Try />} />
            <Route path="/app" element={<Shell />}>
              <Route index element={<Overview />} />
              <Route path="practice" element={<Practice />} />
              <Route path="calls" element={<History />} />
              <Route path="calls/:id" element={<CallView />} />
              <Route path="family" element={<Family />} />
              <Route path="system" element={<System />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </ToastProvider>
  </StrictMode>,
);
