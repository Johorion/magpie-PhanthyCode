export function makeConfig(c) {
  return async (cfg) => {
    cfg.provider ??= {}
    cfg.provider[c.PROVIDER] ??= {
      name: c.PROVIDER_NAME,
      npm: c.SDK,
      api: c.BASE,
      models: c.staticModels(),
    }
  }
}
