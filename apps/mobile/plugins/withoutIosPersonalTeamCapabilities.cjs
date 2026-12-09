const { withEntitlementsPlist } = require("expo/config-plugins");

module.exports = function withoutIosPersonalTeamCapabilities(config) {
  return withEntitlementsPlist(config, (modConfig) => {
    delete modConfig.modResults["aps-environment"];
    delete modConfig.modResults["com.apple.developer.applesignin"];
    delete modConfig.modResults["com.apple.security.application-groups"];
    // LILBOT-HOOK: lilbot-ios-release
    if (
      Array.isArray(modConfig.modResults["com.apple.developer.associated-domains"]) &&
      modConfig.modResults["com.apple.developer.associated-domains"].length === 0
    ) {
      delete modConfig.modResults["com.apple.developer.associated-domains"];
    }
    return modConfig;
  });
};
