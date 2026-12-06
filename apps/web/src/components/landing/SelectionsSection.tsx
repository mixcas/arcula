import React from "react";
import { Box, SimpleGrid, Text, Title } from "@mantine/core";
import { LANDING_SELECTIONS } from "./content";
import { LANDING_PALETTE, LANDING_RULE } from "./palette";
import LandingSection, { LandingSectionHeading } from "./Section";

/**
 * Selections: a curated subset with its own address and audience.
 *
 * The section is the page's second product concept after the kinds, so it is
 * composed as prose rather than as a feature card: the heading and the lede sit
 * in a readable measure, and the three distinctions are columns of text under
 * a hairline each. There is no card and no control, because the section is
 * explaining the model, not offering a choice.
 *
 * The distinctions are `h3`s beneath the section's one `h2`, which keeps the
 * page's heading order intact while letting a screen reader move between the
 * audience, the order and the PDF. On a phone the grid collapses to one column
 * and the rules become separators between the distinctions.
 */
const SelectionsSection: React.FC = () => (
  <LandingSection>
    <LandingSectionHeading
      label={LANDING_SELECTIONS.label}
      heading={LANDING_SELECTIONS.heading}
    />
    <Text fz={{ base: "lg", md: "xl" }} lh={1.45} maw={640} mt="lg">
      {LANDING_SELECTIONS.lede}
    </Text>

    <SimpleGrid
      cols={{ base: 1, md: 3 }}
      spacing={{ base: 0, md: "xl" }}
      verticalSpacing="lg"
      mt={{ base: "xl", md: 48 }}
    >
      {LANDING_SELECTIONS.facts.map((fact) => (
        <Box key={fact.title} pt="md" style={{ borderTop: LANDING_RULE }}>
          <Title
            order={3}
            ff="text"
            fw={400}
            tt="none"
            fz={{ base: "lg", md: "xl" }}
            lh={1.25}
          >
            {fact.title}
          </Title>
          <Text c={LANDING_PALETTE.muted} lh={1.5} mt="xs">
            {fact.body}
          </Text>
        </Box>
      ))}
    </SimpleGrid>
  </LandingSection>
);

export default SelectionsSection;
