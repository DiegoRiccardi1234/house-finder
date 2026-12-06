# Product

## Register

product

## Users

People looking for rental housing in Italy, using their own Windows computer and a local browser. They compare listings, maintain search preferences and review AI suggestions before acting.

## Product Purpose

Collect rental listings from configured sources, preserve an understandable archive and help the user compare homes. Keep scans manual and personal accounts, credentials and history local.

Since 1.9 the only external services the interface itself contacts are OpenStreetMap: map tiles, and Nominatim for the reference point and for listing addresses (rate-limited and cached). Since 1.9.10 also the OpenStreetMap foot router (routing.openstreetmap.de) for walking minutes to the reference point: only the two coordinates are sent, one request per second, cached. Since 1.10.0 also Transitous (api.transitous.org, free and open, official GTT timetables) for public-transport minutes to the reference point: again only the two coordinates and the arrival time, one request per second, at most 40 per scan, cached for 30 days.

## Brand Personality

Calm, practical, readable. Italian labels describe user actions rather than implementation files. Preserve the established sage and warm-neutral House Finder interface.

## Anti-references

No marketing dashboard redesign, decorative metrics, card grids for every setting, automatic account activation or invisible changes to search preferences.

## Design Principles

- Extend the existing components and navigation rather than replacing them.
- Separate connection setup, task routing and diagnostics.
- Show which listing context is sent to the selected AI connection.
- Keep proposals distinct from confirmed actions.
- Make busy, failed and unavailable states actionable without exposing secrets.

## Accessibility & Inclusion

Use existing labelled controls, keyboard navigation, visible focus, semantic buttons and tabs. Preserve light/dark themes, self-hosted fonts and mobile layouts. Respect reduced motion and communicate states with text as well as color.
