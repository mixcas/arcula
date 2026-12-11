# Feature specs

The contracts for features that need more than an ADR: what the feature is, the
decisions behind it, and where the behaviour is tested. A spec is the plan;
[DESIGN.md](../../DESIGN.md) is the as-built record. Read one before designing
in its area, so a settled contract is not reopened by accident.

The unit is **Catalogue** ([GLOSSARY.md](../../GLOSSARY.md)). A spec written
before [ADR-0010](../adr/0010-collector-artist-and-gallery-are-catalogue-kinds-not-account-roles.md)
may still say "Collection" and says so in its own header.

| Spec                                            | What it specifies                                                                                    | Read it before                                                    |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| [Agent access](agent-access.md)                 | The hosted MCP server, its tools and how an agent reaches a Catalogue                                | Changing the agent surface or how an agent authenticates          |
| [Artworks manage view](artworks-manage-view.md) | The Catalogue's artwork list: columns, search, selection and bulk actions                            | Changing the manage list's rows, search or actions                |
| [Page metadata](page-metadata.md)               | The document title on every route, and the landing and public views' description and Open Graph tags | Changing a route's title, description or social preview           |
| [PDF export](pdf-export.md)                     | The Catalogue PDF: membership, order, page plan, geometry and fonts                                  | Changing what the Catalogue PDF prints or how its pages are built |
| [PDF import](pdf-import.md)                     | Extracting a source PDF in the browser and staging its candidates                                    | Changing how a source PDF is read or its candidates reviewed      |
| [Selections](selections.md)                     | A curated, ordered subset with its own address and audience                                          | Changing what a Selection is, its address, audience or PDF        |
| [Selections manage view](selections-views.md)   | The Selections list's Table and Grid, server-side name search, browser sort and paging, and its card | Changing the Selections list's views, search, sort or paging      |

Open a spec for its full contract; this table only decides which one to open.
