# Evil Dance

Controlador rítmico arcade de mesa em tempo real desenvolvido para a disciplina de **Software em Tempo Real (STR)** — Universidade Federal do Ceará (UFC – Campus Sobral, Prof. Evilásio Costa Junior) — e apresentado na **ExpoIoT**.

O projeto integra **4 pads táteis físicos** acionados com as mãos, **4 LEDs arcade independentes**, microcontrolador **ESP32 com FreeRTOS** (firmware modular em `.h`/`.cpp`), broker **Eclipse Mosquitto** local e uma aplicação web em **HTML, CSS e JavaScript puro** (sem dependências externas) com geração automática de fases via **Web Audio API (DSP)**.

---

## Equipe

| Dupla | Responsabilidade | Integrantes |
| :--- | :--- | :--- |
| **Dupla 1** | Hardware de Mesa (Pads, Alumínio/EVA e Acabamento) | Vitória Emilly Santos Melo · Ryan Gomes Magalhães Lima |
| **Dupla 2** | Firmware ESP32 (FreeRTOS, ISRs, LEDs, NVS) e Broker MQTT | Artur Jardel Soares Gomes · Victor Emanuel Fontenele Lima |
| **Dupla 3** | Interface Web, Motor Rítmico (DSP) e Ranking | Arthur Vieira de Lacerda Fialho · Jonathan Fernandes da Costa |

---

## Arquitetura do Sistema

```text
[Controlador de Mesa: 4 Pads + 4 LEDs]
        │  Contato com GND (borda FALLING)
        ▼
[ESP32 + FreeRTOS (esp32/DancePad_ESP32/)]
  ├── 4 ISRs (IRAM_ATTR): debounce 140 ms + filtro LOW + LED HIGH + xQueueSendFromISR()
  ├── TaskMQTT (Core 1): bloqueada na fila → publica JSON + status LWT
  └── loop(): atualização contínua dos LEDs + provisionamento Web Serial (Flash NVS)
        │  Wi-Fi 2,4 GHz · MQTT sobre TCP (porta 1883)
        ▼
[Eclipse Mosquitto Local (auto-start via npm start)]
        │  MQTT sobre WebSockets (porta 9001)
        ▼
[Interface Web Evil Dance (Navegador · 60 FPS)]
  ├── Cliente MQTT 3.1.1 nativo em JS + badge ESP32 Online/Offline (LWT)
  ├── Web Audio API (DSP em Worker): estima BPM e gera fases em 3 estágios
  ├── Filtro anti-clique fantasma (320 ms por seta)
  └── Modo Competição (60 s) + Ranking com Pódio em Tela Cheia
```

### Contrato de Rede MQTT

| Tópico | Publisher | Subscriber | Payload (JSON) | Função |
| :--- | :--- | :--- | :--- | :--- |
| `str/ddr/passos` | ESP32 | Web App | `{"seta":"UP","ts":14520}` | Eventos de toque em tempo real (`UP`, `DOWN`, `LEFT`, `RIGHT`) |
| `str/ddr/status` | ESP32 (LWT) | Web App | `{"device":"ESP32","status":"online","ip":"10.x.x.x"}` / `"offline"` | Presença retida (*Last Will and Testament*) |

---

## Pinout Oficial do ESP32

| Direção / Função | Cor Oficial (LED e Tela) | Modo GPIO | Pino no ESP32 |
| :--- | :--- | :--- | :--- |
| Terra comum (`GND`) | Malha das 4 bases + cátodos dos LEDs | Referência `0 V` | `GND` |
| **CIMA (`UP`)** | Verde (`#22e564`) | `INPUT_PULLUP` / `OUTPUT` | `D15` (Entrada) · `D19` (LED) |
| **BAIXO (`DOWN`)** | Vermelho (`#ff3b3b`) | `INPUT_PULLUP` / `OUTPUT` | `D18` (Entrada) · `D22` (LED) |
| **ESQUERDA (`LEFT`)** | Azul (`#2997ff`) | `INPUT_PULLUP` / `OUTPUT` | `D5` (Entrada) · `D23` (LED) |
| **DIREITA (`RIGHT`)** | Amarelo (`#ffd60a`) | `INPUT_PULLUP` / `OUTPUT` | `D4` (Entrada) · `D21` (LED) |
| Provisionamento USB | Web Serial (`115200 baud`) | UART0 + Flash NVS | Porta USB |

---

## Estrutura do Repositório

```text
Dance-Pad/
├── index.html                        # Interface principal (alto contraste + Ranking em destaque)
├── css/
│   ├── styles.css                    # Estilos base e layout responsivo
│   └── addons.css                    # Tema alto contraste (local aberto), 4 cores, pódio e alertas de fase
├── src/
│   ├── app.js                        # Orquestração da UI, Web Serial, MQTT, importação e ranking
│   ├── audio/
│   │   ├── analysis.js               # Pipeline DSP (FFT 3 bandas, autocorrelação BPM, geração de fases)
│   │   ├── analysis-worker.js        # Web Worker dedicado para análise sem travar os 60 FPS
│   │   ├── audio.js                  # AudioTransport sincronizado ao relógio de saída de áudio
│   │   └── synth.js                  # Sintetizador determinístico usado na suíte de testes DSP
│   ├── data/
│   │   └── catalog.js                # Catálogo das 4 músicas salvas (Tim Maia, Michel Teló, etc.)
│   ├── game/
│   │   ├── game.js                   # Loop 60 FPS, alertas de estágio e trava anti-repique (320 ms)
│   │   ├── scoring.js                # Janelas de julgamento (±130 / ±220 / ±280 ms) e pontuação
│   │   └── ranking.js                # Persistência do Ranking e escolha da Música do Desafio
│   └── input/
│       ├── input.js                  # Fronteira unificada (MQTT + teclado + toque)
│       ├── mqtt-client.js            # Cliente MQTT WebSocket sem dependências (reconexão + keep-alive)
│       └── mqtt-packets.js           # Codec binário MQTT 3.1.1 (CONNECT, CONNACK, PUBLISH, SUBSCRIBE)
├── esp32/
│   └── DancePad_ESP32/               # Firmware modular compatível com Arduino IDE
│       ├── DancePad_ESP32.ino        # Orquestração limpa (setup e loop)
│       ├── config.h                  # Pinout, debounce (140 ms), fila e tópicos MQTT
│       ├── types.h                   # Enum DirecaoSeta, structs EventoPasso_t e ConfigRede_t
│       ├── hardware.h / .cpp         # 4 ISRs em IRAM_ATTR, fila FreeRTOS e controle dos 4 LEDs
│       ├── storage.h / .cpp          # Persistência Flash NVS (Preferences) e parser Web Serial
│       └── network.h / .cpp          # Wi-Fi STA, MQTT + LWT e TaskMQTT FreeRTOS (Core 1)
├── scripts/
│   └── serve.mjs                     # Servidor HTTP (:4173), /api/info e auto-start do Mosquitto
├── tests/                            # 12 testes unitários automatizados (node --test)
├── assets/audio/                     # Faixas MP3 salvas no projeto
├── docs/
│   └── DOCUMENTO_FINAL_STR.md        # Relatório técnico final da disciplina (padrão ABNT)
└── str_mosquitto.conf                # Configuração Mosquitto (TCP 1883 + WebSockets 9001)
```

---

## Como Executar

### Pré-requisitos
- **Node.js 20+** (não precisa rodar `npm install` — zero dependências externas)
- **Eclipse Mosquitto** instalado para operação local com o ESP32
- **Arduino IDE** com suporte a ESP32 e biblioteca *PubSubClient* (apenas para gravar o firmware uma única vez)

### 1. Iniciar o servidor web e o broker Mosquitto
```powershell
npm start
```
O servidor sobe em **http://localhost:4173** e inicia automaticamente o **Mosquitto** nas portas `1883` (ESP32) e `9001` (WebSockets). Caso o serviço padrão do Windows esteja ocupando `127.0.0.1:1883`, o script realiza o bind diretamente no IP Wi-Fi da máquina.

### 2. Gravar o firmware no ESP32 (uma única vez)
1. Abra `esp32/DancePad_ESP32/DancePad_ESP32.ino` na Arduino IDE (todas as abas `.h` e `.cpp` carregam automaticamente).
2. Selecione a placa ESP32 e faça upload em `115200` ou `460800` baud.

### 3. Configurar Wi-Fi e Broker pelo Navegador (Web Serial)
1. Conecte o notebook a uma rede Wi-Fi **2,4 GHz** (recomendado hotspot do celular em eventos).
2. Abra **http://localhost:4173** no Chrome ou Edge e clique no botão **MQTT**.
3. Clique em **Mosquitto Local (WS)** → **Conectar**.
4. Informe o **SSID** e a **senha** do Wi-Fi `2,4 GHz`, verifique o IP detectado automaticamente e clique em **Gravar no ESP32 via USB**.
5. Quando o indicador superior ficar **`ESP32: Online`**, o controlador está pronto para uso.

---

## Jogabilidade, Calibração e Recursos

- **Músicas salvas e importação livre:** 4 faixas prontas (*Tim Maia – Não Quero Dinheiro*, *Michel Teló – Ai Se Eu Te Pego*, *Chitãozinho & Xororó – Evidências* e *Felipe & Rodrigo – Pós*) + importação por botão ou **arrastar e soltar (Drag & Drop)** de qualquer MP3/WAV/OGG. Qualquer faixa pode ser definida como **Música do Desafio**.
- **Modo Competição (60 s):** 3 estágios progressivos com alertas animados na pista (**Fase 1 · Aquecimento** `0:00–0:18`, **Fase 2 · Acelerando!** `0:18–0:42` e **Fase 3 · Sprint Final!** `0:42–1:00`), seguidos de animação de colocação no Ranking.
- **Ranking em Destaque:** Pódio Top 3 no topo com animação dos dançarinos ao lado do 1º lugar (com hover para o vídeo original) e botão **Destacar na Tela** (tela cheia) para exibição contínua no monitor do estande.
- **Janelas de julgamento calibradas para hardware físico + Wi-Fi:** `Perfeito` (`±130 ms`, 1.000 pts), `Muito bem` (`±220 ms`, 700 pts) e `Bom` (`±280 ms`, 400 pts), com compensação manual de offset (`-250` a `+250 ms`) e trava anti-repique de `320 ms` contra cliques fantasmas.
- **Teclado:** `← ↑ ↓ →` também jogam normalmente; `Espaço` pausa e `Esc` volta para a seleção.

---

## Testes Automatizados

```powershell
npm test
npm run check
```

Executa a verificação de sintaxe de todos os módulos e os **12 testes unitários** (DSP, silêncios, simetria de janelas, pontuação/combo, `InputRouter`, codec MQTT 3.1.1, ranking e geração das 3 fases progressivas).
