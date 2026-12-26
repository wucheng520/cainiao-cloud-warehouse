const fs = require("node:fs");
const path = require("node:path");
const { buildBranding } = require("../desktop/shared/branding.cjs");

function preparedChannel() {
  try {
    return JSON.parse(fs.readFileSync(path.resolve("build", "private", "build-info.json"), "utf8")).channel;
  } catch {
    return "development";
  }
}

const branding = buildBranding(preparedChannel());

module.exports = {
  appId: "com.wucheng.cainiao.warehouse",
  executableName: "CainiaoWarehouse",
  productName: branding.productName,
  artifactName: `CainiaoWarehouse${branding.artifactMarker}-Setup-\${version}-\${arch}.\${ext}`,
  directories: {
    output: path.resolve("../../.local/dist/desktop"),
    buildResources: "build"
  },
  files: [
    "desktop/**/*",
    "!desktop/launcher/**/*",
    "!desktop/refund-return/tests/**/*",
    "!desktop/workbench-client/**/*",
    "!desktop/workbench-migration/**/*",
    "!desktop/workbench/{gateway,server,store,manifest,policy}.mjs",
    "!desktop/modules/{module-manager,package-format,service-lifecycle,electron-lifecycle}.mjs",
    "!desktop/invoice-module/**/*",
    "core/**/*",
    "config.json",
    "package.json"
  ],
  extraResources: [
    { from: "build/private/build-info.json", to: "build-info.json" }
  ],
  asar: true,
  asarUnpack: ["node_modules/sql.js/dist/sql-wasm.wasm"],
  npmRebuild: false,
  win: {
    icon: "desktop/assets/lingtu-icon.png",
    target: [
      { target: "nsis", arch: ["x64"] }
    ]
  },
  mac: {
    icon: "desktop/assets/lingtu-icon.png",
    category: "public.app-category.business",
    target: "dmg",
    identity: "-",
    hardenedRuntime: false,
    artifactName: "CainiaoWarehouse-${version}-mac-${arch}.${ext}"
  },
  nsis: {
    include: "build/local-web.nsh",
    oneClick: false,
    allowToChangeInstallationDirectory: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: branding.productName,
    deleteAppDataOnUninstall: false
  }
};
