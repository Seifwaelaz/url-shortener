import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import "./styles.css";
import { Home } from "./pages/Home";
import { AdminLayout } from "./pages/admin/AdminLayout";
import { Admins } from "./pages/admin/Admins";
import { Audit } from "./pages/admin/Audit";
import { AuthProvider } from "./pages/admin/auth";
import { Creators } from "./pages/admin/Creators";
import { Links } from "./pages/admin/Links";
import { Overview } from "./pages/admin/Overview";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route
          path="/admin"
          element={
            <AuthProvider>
              <AdminLayout />
            </AuthProvider>
          }
        >
          <Route index element={<Overview />} />
          <Route path="links" element={<Links />} />
          <Route path="creators" element={<Creators />} />
          <Route path="admins" element={<Admins />} />
          <Route path="audit" element={<Audit />} />
          <Route path="*" element={<Navigate to="/admin" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
