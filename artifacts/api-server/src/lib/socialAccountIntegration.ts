// The integration registry is shared. Only check non-secret metadata and always
// bind the account itself to the current tenant and organisation in the caller.
export const enabledSocialIntegration = `i.is_enabled AND
  (lower(i.category) IN ('social','social_media') OR i.key IN ('instagram','facebook_messenger'))`;

// Only static aliases from the queries below are permitted. Custom gateway keys
// keep their existing binding and require an independent provider receipt.
export function accountIntegrationSQL(alias: "account" | "a" | "candidate"): string {
  return `EXISTS (SELECT 1 FROM integrations i WHERE i.key=${alias}.integration_key
    AND ${enabledSocialIntegration}
    AND CASE i.key
      WHEN 'instagram' THEN ${alias}.provider IN ('meta','instagram') AND ${alias}.account_kind <> 'AD_ACCOUNT'
      WHEN 'facebook_messenger' THEN ${alias}.provider IN ('meta','facebook') AND ${alias}.account_kind <> 'AD_ACCOUNT'
      WHEN 'meta_ads' THEN ${alias}.provider IN ('meta','facebook','instagram')
      WHEN 'twitter' THEN ${alias}.provider IN ('twitter','x')
      WHEN 'linkedin' THEN ${alias}.provider='linkedin'
      WHEN 'youtube' THEN ${alias}.provider='youtube'
      WHEN 'tiktok' THEN ${alias}.provider='tiktok'
      WHEN 'vk' THEN ${alias}.provider='vk'
      ELSE true END)`;
}
