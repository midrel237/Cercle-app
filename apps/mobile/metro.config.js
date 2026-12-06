// Configuration Metro du monorepo (apps/mobile + apps/backend + packages/*).
//
// Deux réglages, tous deux liés au hissage des dépendances à la racine.
//
// 1. watchFolders / nodeModulesPaths : les dépendances de apps/mobile sont
//    installées à la racine du workspace, Metro doit donc la surveiller et
//    y chercher les modules.
//
// 2. resolveRequest : garde-fou contre deux React dans le même bundle.
//    `prisma` (apps/backend) tire Prisma Studio, qui déclare React en
//    peerDependency `^18 || ^19` ; npm peut donc hisser à la racine une
//    version différente de celle qu'épingle le SDK Expo. react-native et
//    expo chargent alors une copie, le code de l'app l'autre — c'est
//    « Invalid hook call » et écran blanc au lancement. Les versions sont
//    aujourd'hui alignées (react épinglé à la racine, cf. package.json), ce
//    qui règle le problème dans l'arbre npm ; ce garde-fou le règle aussi
//    dans le bundle, au cas où une installation future rouvrirait l'écart.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];

// Ces paquets doivent exister en un seul exemplaire dans le bundle.
const SINGLETONS = new Set(['react', 'react-dom']);
// Origine de référence : la résolution part toujours de apps/mobile, quel
// que soit le module qui fait l'import (donc apps/mobile/node_modules puis,
// à défaut, la racine) — jamais l'inverse.
const appOrigin = path.join(projectRoot, 'index.js');

config.resolver.resolveRequest = (context, moduleName, platform) => {
  const pkg = moduleName.startsWith('@')
    ? moduleName.split('/').slice(0, 2).join('/')
    : moduleName.split('/')[0];

  if (SINGLETONS.has(pkg)) {
    return context.resolveRequest({ ...context, originModulePath: appOrigin }, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
