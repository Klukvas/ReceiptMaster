import { useEffect } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { landingLangFromPath, landingPathFor } from "../lib/landing-locale";
import { SITE_URL } from "../components/seo/constants";
import { LandingPage } from "./LandingPage";
import { SEO } from "../components/seo/SEO";
import { useTranslation } from "../hooks/useTranslation";
import {
  OrganizationJsonLd,
  WebSiteJsonLd,
  SoftwareAppJsonLd,
} from "../components/seo/JsonLd";

const alternates = (["en", "uk", "ru", "x-default"] as const).map((hreflang) => ({
  hreflang,
  href: SITE_URL + landingPathFor(hreflang === "x-default" ? "en" : hreflang),
}));

export const HomePage = () => {
  const { t, currentLanguage, changeLanguage } = useTranslation();
  const { pathname, search, hash, state } = useLocation();
  const language = landingLangFromPath(pathname) ?? currentLanguage;

  // An explicit switch to English takes precedence over the previous cached preference.
  const redirect = pathname === "/" && currentLanguage !== "en" && state?.selectedLandingLanguage !== "en";
  useEffect(() => {
    if (!redirect && language !== currentLanguage) changeLanguage(language);
  }, [redirect, language, currentLanguage, changeLanguage]);

  if (redirect) {
    return <Navigate replace to={{ pathname: landingPathFor(currentLanguage), search, hash }} />;
  }
  return (
    <>
      <SEO
        path={landingPathFor(language)}
        alternates={alternates}
        fullTitle={t("seo.landing.title")}
        lang={language}
        description={t("seo.landing.description")}
      />
      <OrganizationJsonLd />
      <WebSiteJsonLd />
      <SoftwareAppJsonLd />
      <LandingPage />
    </>
  );
};
