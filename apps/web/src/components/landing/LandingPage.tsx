import React from "react";
import { Box } from "@mantine/core";
import PageHead from "@/metadata/PageHead";
import AgentBand from "./AgentBand";
import CataloguesSection from "./CataloguesSection";
import { LANDING_METADATA } from "./content";
import FeaturesSection from "./FeaturesSection";
import FinalAction from "./FinalAction";
import GettingStartedSection from "./GettingStartedSection";
import HeroSection from "./HeroSection";
import { LANDING_PALETTE } from "./palette";
import QuestionsSection from "./QuestionsSection";
import RecordSection from "./RecordSection";
import SelectionsSection from "./SelectionsSection";
import SiteFooter from "./SiteFooter";

/**
 * The public home page: what Árcula is, who it is for, and how to start.
 *
 * The page is the shell only: it places the sections in reading order and owns
 * nothing else. Every section is a band with its own surface, container and
 * rhythm, their copy lives in `content.ts`, and the page's own head metadata
 * is declared here so it unmounts with the route. The order is the argument —
 * the promise and an example, what a record holds, the three kinds, the
 * selections, how to begin, what the product does, the agent band, the
 * questions, one last ask and the footer.
 *
 * The head metadata passes through the same `PageHead` every route uses, so
 * the title and Open Graph tags unmount with the route. The landing is the one
 * page whose title is written whole — it is the brand's product line, not a
 * document's name — and its URL is built from the configured origin rather
 * than a hardcoded address.
 */
const LandingPage: React.FC = () => (
  <Box bg={LANDING_PALETTE.paper}>
    <PageHead
      title={LANDING_METADATA.title}
      description={LANDING_METADATA.description}
      og={{ type: LANDING_METADATA.type, path: "/" }}
    />

    <HeroSection />
    <RecordSection />

    <CataloguesSection />
    <SelectionsSection />
    <GettingStartedSection />

    <FeaturesSection />
    <AgentBand />

    <QuestionsSection />
    <FinalAction />
    <SiteFooter />
  </Box>
);

export default LandingPage;
