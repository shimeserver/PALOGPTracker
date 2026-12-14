const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

const path = require('path');
config.watchFolders = [
  ...(config.watchFolders ?? []),
  ...['../shared/src', '../web/src/data', '../web/src/assets'].map(dir => path.resolve(__dirname, dir)),
];

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'react-dom/client' || moduleName === 'react-dom') {
    return { type: 'empty' };
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
