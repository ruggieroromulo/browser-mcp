# browser-mcp

MCP local de automação de navegador (puppeteer-core + Chrome do sistema), para uso com o Claude Code.

## Requisitos

- Node.js (testado com v16)
- Google Chrome instalado na máquina (não usa Chromium embutido)

## Instalação

```bash
npm install
```

## Configuração

Por padrão o servidor espera o Chrome em `/usr/bin/google-chrome-stable`. Se o seu caminho for diferente, defina a variável de ambiente:

```bash
export BROWSER_MCP_CHROME_PATH=/caminho/para/seu/chrome
```

Downloads feitos pelo navegador vão para `./downloads` por padrão. Para mudar:

```bash
export BROWSER_MCP_DOWNLOAD_DIR=/caminho/para/downloads
```

## Registrar no Claude Code

```bash
claude mcp add browser -- node /caminho/completo/para/browser-mcp/server.js
```

Ajuste `/caminho/completo/para/browser-mcp` para onde você clonou/descompactou este projeto.
