import React from "react";
import { SEO } from "../seo/SEO";

// Offset by half the idle form height so extra messages only grow downwards.
const formPosition = {
  forgot: "items-start pt-[max(3rem,calc(50svh_-_10.25rem))] sm:pt-[max(3rem,calc(50svh_-_10rem))] pb-12",
  reset: "items-start pt-[max(3rem,calc(50svh_-_12.125rem))] sm:pt-[max(3rem,calc(50svh_-_11.25rem))] pb-12",
};

interface AuthPageLayoutProps {
  formStage?: keyof typeof formPosition;
  title: string;
  subtitle?: string;
  path: string;
  /** Moved to on state changes, so a screen reader hears the new state. */
  headingRef?: React.Ref<HTMLHeadingElement>;
  children: React.ReactNode;
}

/** Standalone, non-indexed frame for the password reset pages (same look as the sign-in page). */
export const AuthPageLayout: React.FC<AuthPageLayoutProps> = ({
  title,
  subtitle,
  path,
  headingRef,
  formStage,
  children,
}) => (
  <div
    className={`min-h-screen flex justify-center bg-surface-alt px-4 sm:px-6 lg:px-8 transition-colors duration-200 ${
      formStage ? formPosition[formStage] : "items-center py-12"
    }`}
  >
    <SEO title={title} path={path} noindex />
    <div className="max-w-md w-full space-y-8">
      <div>
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="mt-6 text-center text-3xl font-extrabold text-content focus:outline-none"
        >
          {title}
        </h1>
        {subtitle && (
          <p className="mt-2 text-center text-sm text-content-secondary">
            {subtitle}
          </p>
        )}
      </div>
      {children}
    </div>
  </div>
);
