export const services = [
  {
    id: "slack",
    name: "Slack",
    group: "Communication",
    action: "Count visible active public channels in the first 100 results.",
    scope:
      "Slack identity and public channel metadata (channels:read). No messages.",
    guide: "https://docs.slack.dev/reference/methods/conversations.list/",
  },
  {
    id: "discord",
    name: "Discord",
    group: "Communication",
    action: "Count servers in the first 100 visible to the connected account.",
    scope: "List visible servers (guilds).",
    guide:
      "https://discord.com/developers/docs/resources/user#get-current-user-guilds",
  },
  {
    id: "github",
    name: "GitHub",
    group: "Development",
    action:
      "Count open issues and pull requests assigned to the account in the first 20 results. If unavailable, check the public repository count.",
    scope:
      "Public GitHub access. No private repository permission requested by direct sign-in.",
    guide: "https://docs.github.com/en/rest/issues/issues",
  },
  {
    id: "gitlab",
    name: "GitLab",
    group: "Development",
    action:
      "Count open issues assigned to the account in the first 20 results.",
    scope: "Read GitLab.com issues (read_api).",
    guide: "https://docs.gitlab.com/api/issues/",
  },
  {
    id: "linear",
    name: "Linear",
    group: "Projects",
    action:
      "Count assigned issues excluding completed and canceled work in the first 50 results.",
    scope: "Read assigned issues.",
    guide: "https://linear.app/developers/graphql",
  },
  {
    id: "notion",
    name: "Notion",
    group: "Projects",
    action: "Count up to 50 pages shared with the integration.",
    scope: "Read content. Share only the intended pages.",
    guide: "https://developers.notion.com/reference/post-search",
  },
  {
    id: "asana",
    name: "Asana",
    group: "Projects",
    action: "Count accessible workspaces in the first 50 results.",
    scope: "Read workspaces (workspaces:read).",
    guide: "https://developers.asana.com/reference/getworkspaces",
  },
  {
    id: "todoist",
    name: "Todoist",
    group: "Projects",
    action:
      "Count active and overdue tasks in the first 50 results using UTC dates.",
    scope: "Read task data (data:read).",
    guide: "https://developer.todoist.com/api/v1/",
  },
  {
    id: "hubspot",
    name: "HubSpot",
    group: "Sales & marketing",
    action: "Count up to 20 active contact records in this account.",
    scope: "Read contact records (crm.objects.contacts.read).",
    guide:
      "https://developers.hubspot.com/docs/api-reference/crm-contacts-v3/basic/get-crm-v3-objects-contacts",
  },
  {
    id: "stripe",
    name: "Stripe",
    group: "Sales & marketing",
    action: "Count up to 10 open invoices and identify test or live mode.",
    scope: "Read invoice status through Stripe Connect.",
    guide: "https://docs.stripe.com/api/invoices/list",
  },
  {
    id: "vercel",
    name: "Vercel",
    group: "Development",
    action: "Check the latest 20 deployments for errors or builds in progress.",
    scope: "Deployment status for the intended account or team.",
    guide:
      "https://vercel.com/docs/rest-api/reference/endpoints/deployments/list-deployments",
  },
  {
    id: "airtable",
    name: "Airtable",
    group: "Files",
    action: "Count bases in the first page available to this connection.",
    scope: "Read base schemas (schema.bases:read) for selected bases.",
    guide: "https://airtable.com/developers/web/api/list-bases",
  },
  {
    id: "dropbox",
    name: "Dropbox",
    group: "Files",
    action: "Check used storage in MiB for the connected account.",
    scope: "Read account information (account_info.read).",
    guide:
      "https://www.dropbox.com/developers/documentation/http/documentation#users-get_space_usage",
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    group: "Operations",
    action: "Count active and pending zones in the first 50 results.",
    scope: "Zone Read for selected zones.",
    guide:
      "https://developers.cloudflare.com/api/resources/zones/methods/list/",
  },
  {
    id: "sentry",
    name: "Sentry",
    group: "Operations",
    action: "Count visible organizations in the first 50 results.",
    scope: "Read organization information (org:read).",
    guide: "https://docs.sentry.io/api/organizations/list-your-organizations/",
  },
] as const;
