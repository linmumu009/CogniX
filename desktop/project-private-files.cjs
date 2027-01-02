'use strict';

// Shared by explicit deliveries and isolated thread workspaces. Inspect every
// path component on both platforms. This screens names, never file contents.
function privateFile(relative,{allowEnvTemplates=false}={}) {
  return relative.split(/[\\/]/).some(part=>
    /^\.(?:git|ssh|aws|azure|gnupg|docker|kube|netrc|npmrc|pypirc|git-credentials)$/i.test(part) ||
    (/^\.env(?:\..*)?$/i.test(part) && !(allowEnvTemplates && /^\.env\.(?:example|template|sample)$/i.test(part))) ||
    /^(?:id_(?:rsa|dsa|ed25519|ecdsa)|(?:credentials?|secrets?|service[._-]?account)(?:\..*)?)$/i.test(part) ||
    /\.(?:pem|pfx|key|p12|pkcs12|jks|keystore|kdbx|lnk|url|webloc|alias|app|desktop)$/i.test(part));
}

module.exports = {privateFile};
