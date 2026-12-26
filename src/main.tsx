import React from "react";
import ReactDOM from "react-dom/client";
import { createBrowserRouter, createRoutesFromElements, Navigate, Outlet, Route, RouterProvider } from "react-router-dom";
import { AuthProvider } from "./lib/auth";
import { AdminRoute } from "./components/AdminRoute";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { Layout } from "./components/Layout";
import { Landing } from "./routes/Landing";
import { Login } from "./routes/Login";
import { Register } from "./routes/Register";
import { LegalDocumentPage } from "./routes/LegalDocumentPage";
import { AppleOnboarding } from "./routes/AppleOnboarding";
import { MailOnboarding } from "./routes/MailOnboarding";
import { Dashboard } from "./routes/Dashboard";
import { ProfileSettings } from "./routes/ProfileSettings";
import { SecuritySettings } from "./routes/SecuritySettings";
import { PlanSettings } from "./routes/PlanSettings";
import { ConnectedServices } from "./routes/ConnectedServices";
import { AdminPanel } from "./routes/AdminPanel";
import { ManagedUser } from "./components/ManagedUser";
import { AdminAudit, UserAudit } from "./routes/AdminAudit";
import { UserDetail } from "./routes/UserDetail";
import { UserPermissionEditor } from "./routes/UserPermissionEditor";
import { ServiceAccessEditor } from "./routes/ServiceAccessEditor";
import { PageAccessEditor } from "./routes/PageAccessEditor";
import { ToastProvider } from "./components/Toast";
import { GlobalInteractions } from "./components/GlobalInteractions";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import "./styles/globals.css";
import "./styles/exhibition-theme.css";
import "./styles/admin.css";

const MailAccountManager = React.lazy(() => import("./routes/MailAccountManager").then((module) => ({ default: module.MailAccountManager })));
const MailSync = React.lazy(() => import("./routes/MailSync").then((module) => ({ default: module.MailSync })));
const UserManagement = React.lazy(() => import("./routes/UserManagement").then((module) => ({ default: module.UserManagement })));
const PermissionCenter = React.lazy(() => import("./routes/PermissionCenter").then((module) => ({ default: module.PermissionCenter })));

// Data routing allows editors to intercept link, history and programmatic navigation alike.
const router = createBrowserRouter(createRoutesFromElements(
  <Route element={
    <AppErrorBoundary>
      <AuthProvider>
        <ToastProvider>
          <GlobalInteractions />
          <Outlet />
        </ToastProvider>
      </AuthProvider>
    </AppErrorBoundary>
  }>
    <Route path="/" element={<Landing />} />
    <Route path="/login" element={<Login />} />
    <Route path="/register" element={<Register />} />
    <Route path="/terms" element={<LegalDocumentPage kind="terms" />} />
    <Route path="/privacy" element={<LegalDocumentPage kind="privacy" />} />
    <Route element={<ProtectedRoute />}>
      <Route path="/onboarding/apple" element={<AppleOnboarding />} />
      <Route path="/onboarding/mail" element={<MailOnboarding />} />
      <Route element={<Layout />}>
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/services" element={<ConnectedServices />} />
        <Route path="/settings/profile" element={<ProfileSettings />} />
        <Route path="/settings/security" element={<SecuritySettings />} />
        <Route path="/settings/plan" element={<PlanSettings />} />
        <Route element={<AdminRoute />}>
          <Route path="/admin" element={<AdminPanel />} />
          <Route path="/admin/users" element={<UserManagement />} />
          <Route path="/admin/users/:id" element={<ManagedUser />}>
            <Route index element={<UserDetail />} />
            <Route path="permissions" element={<UserPermissionEditor />} />
            <Route path="services" element={<ServiceAccessEditor />} />
            <Route path="pages" element={<PageAccessEditor />} />
            <Route path="audit" element={<UserAudit />} />
          </Route>
          <Route path="/admin/audit" element={<AdminAudit />} />
          <Route path="/admin/permissions" element={<PermissionCenter />} />
          <Route path="/admin/mail" element={<MailAccountManager />} />
          <Route path="/admin/mail-sync" element={<MailSync />} />
        </Route>
      </Route>
    </Route>
    <Route path="*" element={<Navigate to="/" replace />} />
  </Route>,
));

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <RouterProvider router={router} />
    </AppErrorBoundary>
  </React.StrictMode>,
);
