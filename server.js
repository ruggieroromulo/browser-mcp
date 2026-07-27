#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const puppeteer = require('puppeteer-core');

const CHROME_PATH = process.env.BROWSER_MCP_CHROME_PATH || '/usr/bin/google-chrome-stable';
const DOWNLOAD_DIR = process.env.BROWSER_MCP_DOWNLOAD_DIR || path.join(__dirname, 'downloads');

let browser = null;
let page = null;

async function setDownloadBehavior(p) {
	fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
	const client = await p.target().createCDPSession();
	await client.send('Page.setDownloadBehavior', {
		behavior: 'allow',
		downloadPath: DOWNLOAD_DIR
	});
}

async function ensurePage() {
	if (page && !page.isClosed() && browser && browser.isConnected()) {
		return page;
	}
	browser = await puppeteer.launch({
		executablePath: CHROME_PATH,
		headless: 'new',
		args: ['--no-sandbox', '--disable-dev-shm-usage'],
		defaultViewport: { width: 1366, height: 900 }
	});
	browser.once('disconnected', () => {
		browser = null;
		page = null;
	});
	page = await browser.newPage();
	page.setDefaultTimeout(30000);
	await setDownloadBehavior(page);
	return page;
}

async function focusLatestPage() {
	if (!browser) {
		return page;
	}
	const pages = await browser.pages();
	if (pages.length > 0) {
		page = pages[pages.length - 1];
		page.setDefaultTimeout(30000);
		try {
			await page.bringToFront();
			await setDownloadBehavior(page);
		} catch (e) {
			// ignore
		}
	}
	return page;
}

const tools = [
	{
		name: 'browser_navigate',
		description: 'Navega para uma URL no navegador (abre o Chrome na primeira chamada).',
		inputSchema: {
			type: 'object',
			properties: { url: { type: 'string', description: 'URL a abrir' } },
			required: ['url']
		},
		handler: async ({ url }) => {
			const p = await ensurePage();
			await p.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
			return `Navegado para ${url}. Título da página: ${await p.title()}`;
		}
	},
	{
		name: 'browser_click',
		description: 'Clica em um elemento (CSS selector). Espera o elemento existir antes de clicar.',
		inputSchema: {
			type: 'object',
			properties: { selector: { type: 'string', description: 'Seletor CSS do elemento' } },
			required: ['selector']
		},
		handler: async ({ selector }) => {
			const p = await ensurePage();
			await p.waitForSelector(selector, { timeout: 15000 });
			const pagesBefore = (await browser.pages()).length;
			// Dispara os eventos de mouse via JS em vez de usar a simulação de
			// mouse do Puppeteer via CDP: em apps PrimeFaces com diálogos
			// appendTo="@(body)" o clique via CDP nem sempre chega no listener
			// delegado (jQuery), enquanto o dispatchEvent direto no elemento
			// sempre funcionou nos testes.
			await p.evaluate((sel) => {
				const el = document.querySelector(sel);
				if (!el) {
					throw new Error('Elemento não encontrado: ' + sel);
				}
				el.scrollIntoView({ block: 'center', inline: 'center' });
				const rect = el.getBoundingClientRect();
				const opts = {
					bubbles: true,
					cancelable: true,
					view: window,
					clientX: rect.left + rect.width / 2,
					clientY: rect.top + rect.height / 2
				};
				el.dispatchEvent(new MouseEvent('mouseover', opts));
				el.dispatchEvent(new MouseEvent('mousedown', opts));
				el.dispatchEvent(new MouseEvent('mouseup', opts));
				el.dispatchEvent(new MouseEvent('click', opts));
			}, selector);
			await new Promise((r) => setTimeout(r, 500));
			const pagesAfter = (await browser.pages()).length;
			if (pagesAfter > pagesBefore) {
				await focusLatestPage();
				return `Clicado em ${selector} (abriu uma nova aba, foco movido para ela). Título: ${await page.title()}`;
			}
			return `Clicado em ${selector}`;
		}
	},
	{
		name: 'browser_type',
		description: 'Digita texto em um campo (input/textarea). Limpa o campo antes de digitar.',
		inputSchema: {
			type: 'object',
			properties: {
				selector: { type: 'string', description: 'Seletor CSS do campo' },
				text: { type: 'string', description: 'Texto a digitar' }
			},
			required: ['selector', 'text']
		},
		handler: async ({ selector, text }) => {
			const p = await ensurePage();
			await p.waitForSelector(selector, { timeout: 15000 });
			// Mesmo motivo do browser_click: setar o value + disparar input/change
			// via JS é mais confiável do que a simulação de teclado do Puppeteer
			// nessa app (o valor digitado às vezes não "grudava" no campo).
			await p.evaluate((sel, val) => {
				const el = document.querySelector(sel);
				if (!el) {
					throw new Error('Elemento não encontrado: ' + sel);
				}
				el.focus();
				el.value = val;
				el.dispatchEvent(new Event('input', { bubbles: true }));
				el.dispatchEvent(new Event('change', { bubbles: true }));
			}, selector, text);
			return `Digitado em ${selector}`;
		}
	},
	{
		name: 'browser_select',
		description: 'Seleciona uma opção em um <select> pelo value.',
		inputSchema: {
			type: 'object',
			properties: {
				selector: { type: 'string', description: 'Seletor CSS do <select>' },
				value: { type: 'string', description: 'Value da <option> a selecionar' }
			},
			required: ['selector', 'value']
		},
		handler: async ({ selector, value }) => {
			const p = await ensurePage();
			await p.waitForSelector(selector, { timeout: 15000 });
			await p.select(selector, value);
			return `Selecionado ${value} em ${selector}`;
		}
	},
	{
		name: 'browser_wait_for_selector',
		description: 'Espera um elemento aparecer na página (útil após ações AJAX do PrimeFaces).',
		inputSchema: {
			type: 'object',
			properties: {
				selector: { type: 'string', description: 'Seletor CSS a esperar' },
				timeoutMs: { type: 'number', description: 'Timeout em ms (padrão 15000)' }
			},
			required: ['selector']
		},
		handler: async ({ selector, timeoutMs }) => {
			const p = await ensurePage();
			await p.waitForSelector(selector, { timeout: timeoutMs || 15000 });
			return `Elemento ${selector} apareceu`;
		}
	},
	{
		name: 'browser_get_text',
		description: 'Retorna o texto visível de um elemento (ou do body inteiro se selector for omitido).',
		inputSchema: {
			type: 'object',
			properties: { selector: { type: 'string', description: 'Seletor CSS (opcional)' } }
		},
		handler: async ({ selector }) => {
			const p = await ensurePage();
			const sel = selector || 'body';
			await p.waitForSelector(sel, { timeout: 15000 });
			return await p.$eval(sel, (el) => el.innerText);
		}
	},
	{
		name: 'browser_snapshot',
		description: 'Retorna uma árvore de texto compacta com os elementos relevantes (botões, campos, links, dialogs, mensagens) da página ou de um seletor. Alternativa barata ao screenshot quando não é preciso conferir visualmente.',
		inputSchema: {
			type: 'object',
			properties: {
				selector: { type: 'string', description: 'Seletor CSS opcional (padrão: body inteiro)' }
			}
		},
		handler: async ({ selector }) => {
			const p = await ensurePage();
			if (selector) {
				await p.waitForSelector(selector, { timeout: 15000 });
			}
			return await p.evaluate((sel) => {
				const root = sel ? document.querySelector(sel) : document.body;
				if (!root) {
					return 'Elemento não encontrado: ' + sel;
				}
				const lines = [];
				const MAX_NODES = 400;
				let count = 0;

				function isVisible(el) {
					const style = window.getComputedStyle(el);
					return style.display !== 'none' && style.visibility !== 'hidden' && el.offsetParent !== null;
				}

				function shortText(el) {
					let t = '';
					for (const node of el.childNodes) {
						if (node.nodeType === Node.TEXT_NODE) {
							t += node.textContent;
						}
					}
					t = t.trim().replace(/\s+/g, ' ');
					return t.length > 80 ? t.slice(0, 80) + '…' : t;
				}

				function describe(el) {
					const tag = el.tagName.toLowerCase();
					let desc = '<' + tag;
					if (el.id) {
						desc += ' id="' + el.id + '"';
					}
					const role = el.getAttribute('role');
					if (role) {
						desc += ' role="' + role + '"';
					}
					if (tag === 'input' || tag === 'textarea' || tag === 'select') {
						desc += ' value="' + (el.value || '') + '"';
						if (el.type) {
							desc += ' type="' + el.type + '"';
						}
					}
					if (el.classList && el.classList.length) {
						const relevant = Array.from(el.classList).filter((c) => /ui-|dialog|panel|button|btn|error|msg/i.test(c)).slice(0, 3);
						if (relevant.length) {
							desc += ' class="' + relevant.join(' ') + '"';
						}
					}
					desc += '>';
					const text = shortText(el);
					if (text) {
						desc += ' "' + text + '"';
					}
					if (!isVisible(el)) {
						desc += ' [oculto]';
					}
					return desc;
				}

				function isNoteworthy(el) {
					const tag = el.tagName.toLowerCase();
					if (['button', 'input', 'textarea', 'select', 'a', 'label'].includes(tag)) {
						return true;
					}
					if (el.hasAttribute('role')) {
						return true;
					}
					if (/ui-dialog|ui-panel|ui-messages|ui-message/i.test(el.className || '')) {
						return true;
					}
					if (shortText(el)) {
						return true;
					}
					return false;
				}

				function walk(el, depth) {
					if (count >= MAX_NODES || depth > 8) {
						return;
					}
					if (['SCRIPT', 'STYLE', 'SVG', 'LINK', 'NOSCRIPT'].includes(el.tagName)) {
						return;
					}
					const noteworthy = isNoteworthy(el);
					if (noteworthy) {
						lines.push('  '.repeat(depth) + describe(el));
						count++;
					}
					for (const child of el.children) {
						walk(child, noteworthy ? depth + 1 : depth);
					}
				}

				walk(root, 0);
				return lines.join('\n') || '(nenhum elemento relevante encontrado)';
			}, selector || null);
		}
	},
	{
		name: 'browser_upload_file',
		description: 'Faz upload de um arquivo em um <input type="file">.',
		inputSchema: {
			type: 'object',
			properties: {
				selector: { type: 'string', description: 'Seletor CSS do input[type=file]' },
				path: { type: 'string', description: 'Caminho absoluto do arquivo a enviar' }
			},
			required: ['selector', 'path']
		},
		handler: async ({ selector, path: filePath }) => {
			const p = await ensurePage();
			await p.waitForSelector(selector, { timeout: 15000 });
			const input = await p.$(selector);
			await input.uploadFile(filePath);
			return `Upload de ${filePath} feito em ${selector}`;
		}
	},
	{
		name: 'browser_screenshot',
		description: 'Tira um screenshot. Por padrão captura só o viewport em JPEG (mais barato em tokens); use fullPage/format/quality ou selector para outros casos.',
		inputSchema: {
			type: 'object',
			properties: {
				selector: { type: 'string', description: 'Seletor CSS opcional: captura só esse elemento (ex: um dialog) em vez da tela inteira' },
				fullPage: { type: 'boolean', description: 'Captura a página inteira em vez de só o viewport. Padrão false.' },
				format: { type: 'string', description: '"jpeg" (padrão, menor) ou "png"' },
				quality: { type: 'number', description: 'Qualidade JPEG de 1 a 100 (padrão 60). Ignorado em PNG.' }
			}
		},
		handler: async ({ selector, fullPage, format, quality }) => {
			const p = await ensurePage();
			const fmt = format === 'png' ? 'png' : 'jpeg';
			const opts = { encoding: 'base64', type: fmt };
			if (fmt === 'jpeg') {
				opts.quality = typeof quality === 'number' ? quality : 60;
			}
			let buffer;
			if (selector) {
				await p.waitForSelector(selector, { timeout: 15000 });
				const el = await p.$(selector);
				buffer = await el.screenshot(opts);
			} else {
				opts.fullPage = !!fullPage;
				buffer = await p.screenshot(opts);
			}
			return { image: buffer, mimeType: fmt === 'png' ? 'image/png' : 'image/jpeg' };
		}
	},
	{
		name: 'browser_evaluate',
		description: 'Executa um trecho de JavaScript na página e retorna o resultado (serializado em JSON).',
		inputSchema: {
			type: 'object',
			properties: { script: { type: 'string', description: 'Expressão JS a avaliar na página' } },
			required: ['script']
		},
		handler: async ({ script }) => {
			const p = await ensurePage();
			const result = await p.evaluate(new Function(`return (${script});`));
			return typeof result === 'string' ? result : JSON.stringify(result);
		}
	},
	{
		name: 'browser_close',
		description: 'Fecha o navegador (encerra a sessão atual).',
		inputSchema: { type: 'object', properties: {} },
		handler: async () => {
			if (browser) {
				await browser.close();
				browser = null;
				page = null;
			}
			return 'Navegador fechado';
		}
	}
];

function send(message) {
	process.stdout.write(JSON.stringify(message) + '\n');
}

function sendResult(id, result) {
	send({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
	send({ jsonrpc: '2.0', id, error: { code, message } });
}

// Serializa as chamadas de ferramenta: automação de navegador é sequencial por
// natureza (uma call pode navegar/fechar aba enquanto outra ainda está no meio
// de um clique), então rodar duas ao mesmo tempo contra a mesma `page`/`browser`
// corrompe o estado compartilhado.
let queue = Promise.resolve();
function enqueue(fn) {
	const run = queue.then(fn, fn);
	queue = run.then(() => {}, () => {});
	return run;
}

async function handleToolCall(id, params) {
	const tool = tools.find((t) => t.name === params.name);
	if (!tool) {
		sendResult(id, { content: [{ type: 'text', text: `Ferramenta desconhecida: ${params.name}` }], isError: true });
		return;
	}
	try {
		const output = await enqueue(() => tool.handler(params.arguments || {}));
		if (output && typeof output === 'object' && output.image) {
			sendResult(id, { content: [{ type: 'image', data: output.image, mimeType: output.mimeType || 'image/png' }] });
		} else {
			sendResult(id, { content: [{ type: 'text', text: String(output) }] });
		}
	} catch (err) {
		sendResult(id, { content: [{ type: 'text', text: `Erro ao executar ${params.name}: ${err.message}` }], isError: true });
	}
}

async function handleMessage(msg) {
	const { id, method, params } = msg;

	if (method === 'initialize') {
		sendResult(id, {
			protocolVersion: '2024-11-05',
			capabilities: { tools: {} },
			serverInfo: { name: 'browser-mcp', version: '1.0.0' }
		});
		return;
	}

	if (method === 'notifications/initialized') {
		return;
	}

	if (method === 'ping') {
		sendResult(id, {});
		return;
	}

	if (method === 'tools/list') {
		sendResult(id, {
			tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))
		});
		return;
	}

	if (method === 'tools/call') {
		await handleToolCall(id, params);
		return;
	}

	if (id !== undefined) {
		sendError(id, -32601, `Método não suportado: ${method}`);
	}
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on('line', (line) => {
	const trimmed = line.trim();
	if (!trimmed) {
		return;
	}
	let msg;
	try {
		msg = JSON.parse(trimmed);
	} catch (e) {
		return;
	}
	handleMessage(msg).catch((err) => {
		if (msg && msg.id !== undefined) {
			sendError(msg.id, -32000, err.message);
		}
	});
});

rl.on('close', async () => {
	if (browser) {
		await browser.close();
	}
	process.exit(0);
});

async function shutdown() {
	if (browser) {
		await browser.close();
	}
	process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
