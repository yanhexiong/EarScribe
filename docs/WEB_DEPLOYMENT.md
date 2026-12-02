# Web deployment · Web 自托管

## English

Install Node.js 24 with Corepack and extract the `earscribe-web-<version>.tar.gz` archive. Compare the archive’s SHA-256 digest with `SHA256SUMS.txt` before extracting it. The archive contains the built frontend, server, and worker plus the sources and pnpm lockfile. Install the dependencies on the host that will run EarScribe.

```console
corepack pnpm install --frozen-lockfile
corepack pnpm start
```

Open `http://127.0.0.1:4317`. The server and worker run on the same host. Set `LISTENING_DATA_DIR` to choose a persistent study directory, `LISTENING_EXTENSIONS_DIR` to choose where optional inference and media components are installed, or `LISTENING_PORT` to change the port.

| Host    | Default study data                                       |
| ------- | -------------------------------------------------------- |
| Linux   | `$XDG_DATA_HOME/listening` or `~/.local/share/listening` |
| macOS   | `~/Library/Application Support/Listening`                |
| Windows | `%LOCALAPPDATA%\Listening`                               |

For a remote browser, use the same HTTPS origin for the Web app and API. Set a random `LISTENING_ACCESS_TOKEN` and set `LISTENING_ALLOWED_HOSTS` to the public hostname. The server can stay bound to loopback behind your HTTPS reverse proxy. See the [model provider guide](API_INTEGRATION_GUIDE.en.md) for optional provider configuration.

## 简体中文

安装带 Corepack 的 Node.js 24，核对 `earscribe-web-<version>.tar.gz` 的 SHA-256 与 `SHA256SUMS.txt` 一致后再解压。发行包包含构建好的前端、服务、Worker、源代码与 pnpm 锁文件。在运行听写间的主机上执行上面的依赖安装和启动命令，然后访问 `http://127.0.0.1:4317`。

用 `LISTENING_DATA_DIR` 指定持久化学习目录，用 `LISTENING_EXTENSIONS_DIR` 指定可选推理与媒体组件目录，用 `LISTENING_PORT` 修改端口。各平台的默认学习目录见上表。

如果通过远程浏览器访问，使用同一 HTTPS 源提供网页与 API，设置随机 `LISTENING_ACCESS_TOKEN`，并将公开主机名加入 `LISTENING_ALLOWED_HOSTS`。服务可继续绑定回环地址，由 HTTPS 反向代理转发。可选模型服务见 [API 接入教程](API_INTEGRATION_GUIDE.md)。
