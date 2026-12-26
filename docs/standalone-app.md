# 菜鸟云仓独立版

[三端私有构建](https://github.com/wucheng520/cainiao-cloud-warehouse/actions)

应用包含运行概览、商品库存与补货筛选、销售趋势、定时采集和通知设置。

| 平台 | 安装文件 | 运行条件 |
| --- | --- | --- |
| Windows x64 | NSIS 安装器 | 系统 Chrome 用于菜鸟采集和登录 |
| macOS | Apple 芯片和 Intel 各自的 DMG | 系统 Chrome 用于菜鸟采集和登录；私有测试构建未获 Apple 公证 |
| 飞牛 fnOS x86-64 | FPK 和配套 Docker 镜像 | 飞牛应用中心、Docker |

主线构建成功后，登录 GitHub 从 Actions 的 Artifacts 下载。Windows 和 macOS 使用各自的本机数据。飞牛版在 NAS 运行。商品资料中台使用只读接口访问同机飞牛库存。

[飞牛安装手册](deploy/fnos/README.md) · [从中台切换](docs/bom-cutover.md)
