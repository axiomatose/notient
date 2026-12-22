/**
 * Component: The services a board can be linked to
 * Documentation: documentation/backend/services/forgejo.md
 *
 * `available: false` is one we mean to add: Settings lists it as coming later. To add one: a client and mapping like
 * lib/forgejo.js and lib/forgejoSync.js, its accounts kept under its `id` (`provider` in the tables), then `available: true`.
 */
export const PROVIDERS = [
  { id: "forgejo", name: "Forgejo", available: true },
  { id: "gitea", name: "Gitea", available: false },
  { id: "github", name: "GitHub", available: false },
  { id: "gitlab", name: "GitLab", available: false },
  { id: "linear", name: "Linear", available: false },
];
