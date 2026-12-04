**UNIVERSIDADE FEDERAL DO CEARÁ – CAMPUS SOBRAL**

**CURSO DE ENGENHARIA DA COMPUTAÇÃO**

**DISCIPLINA: SOFTWARE EM TEMPO REAL**

**PROFESSOR: EVILÁSIO COSTA JUNIOR**

**EVIL DANCE: CONTROLADOR RÍTMICO ARCADE DE MESA EM TEMPO REAL**

**Arthur Vieira de Lacerda Fialho – 536700**

**Artur Jardel Soares Gomes – 539030**

**Jonathan Fernandes da Costa – 538416**

**Ryan Gomes Magalhães Lima – 538554**

**Victor Emanuel Fontenele Lima – 509539**

**Vitória Emilly Santos Melo – 557520**

**Sobral – CE**

**2026**

## SUMÁRIO

1. INTRODUÇÃO  
2. MATERIAIS E TECNOLOGIAS UTILIZADAS  
   2.1 Materiais Utilizados  
   2.2 Tecnologias Utilizadas  
3. JUSTIFICATIVA DO PROJETO COMO SOFTWARE EM TEMPO REAL  
4. VISÃO GERAL E ARQUITETURA DO SISTEMA  
   4.1 Fluxo Ponta a Ponta  
   4.2 Contratos de Integração e Divisão da Equipe  
5. ESPECIFICAÇÃO DAS TAREFAS DE TEMPO REAL  
   5.1 Captura de Toques nos Pads (`isrGenerica` – 4 ISRs)  
   5.2 Publicação MQTT e Monitoramento LWT (`TaskMQTT`)  
   5.3 Atuação Determinística dos 4 LEDs e Provisionamento Serial (`loop`)  
   5.4 Engine Rítmica, Análise de Áudio (DSP) e Filtro Anti-Repique (Web)  
6. IMPLEMENTAÇÃO DE HARDWARE E SOFTWARE  
   6.1 Hardware e Tabela de Pinout Oficial  
   6.2 Organização Modular do Firmware ESP32  
   6.3 Broker Mosquitto Local, Interface Web e Testes Automatizados  
   6.4 Manual Rápido de Instalação e Operação  
7. CONCLUSÃO  
8. REFERÊNCIAS

## 1. INTRODUÇÃO

Jogos rítmicos interativos constituem um excelente cenário prático para a aplicação de conceitos de **Sistemas Embarcados e Software em Tempo Real (STR)**. Diferentemente de aplicações convencionais em que pequenos atrasos são toleráveis, a experiência musical exige que o intervalo entre a ação física do jogador, o retorno visual no hardware e o julgamento do passo na tela ocorra dentro de janelas temporais estreitas e previsíveis.

O projeto **Evil Dance**, desenvolvido para a disciplina de Software em Tempo Real da Universidade Federal do Ceará (Campus Sobral) e apresentado na **ExpoIoT**, propõe a construção completa de um **controlador rítmico arcade de mesa** de baixo custo, acionado com as mãos, integrado em tempo real a uma aplicação web de alto contraste.

A solução combina quatro pads táteis construídos com papelão, EVA e alumínio reforçado, quatro LEDs arcade independentes nas cores oficiais das setas, um microcontrolador **ESP32** executando **FreeRTOS** (com interrupções de hardware, fila de eventos e armazenamento persistente em memória Flash NVS), um broker **Eclipse Mosquitto** local e uma interface web desenvolvida em HTML5, CSS3 e JavaScript puro com geração automática de fases por processamento digital de sinais (**Web Audio API**).

Para viabilizar a integração limpa em equipe, o desenvolvimento foi organizado em três frentes cooperativas:
- **Dupla 1 (Hardware de Mesa):** Vitória Emilly Santos Melo e Ryan Gomes Magalhães Lima;
- **Dupla 2 (ESP32, FreeRTOS e Broker MQTT):** Artur Jardel Soares Gomes e Victor Emanuel Fontenele Lima;
- **Dupla 3 (Interface Web, DSP e Ranking):** Arthur Vieira de Lacerda Fialho e Jonathan Fernandes da Costa.

## 2. MATERIAIS E TECNOLOGIAS UTILIZADAS

### 2.1 Materiais Utilizados

- **Microcontrolador ESP32 (ESP32-WROOM-32):** unidade principal responsável pela captura de interrupções de hardware, escalonamento de tarefas no FreeRTOS, acionamento dos LEDs e comunicação Wi-Fi/MQTT;
- **4 LEDs Arcade Independentes (Verde, Amarelo, Vermelho e Azul):** feedback luminoso instantâneo acoplado a cada direção do controlador físico;
- **Materiais Estruturais dos 4 Pads Táteis:** papelão rígido, papel alumínio dobrado em 3 a 4 camadas (para resistência mecânica e condutividade), tiras de EVA (atuando como mola de retorno) e fita isolante nas laterais;
- **Cabeamento e Protoboard:** fios de cobre de cabo de rede (núcleo sólido) conectados pela técnica sanduíche às abas de sinal e à malha de terra comum (`GND`), jumpers e protoboard;
- **Infraestrutura do Estande (ExpoIoT):** cabo USB para alimentação e configuração serial do ESP32, notebook executando o servidor web e o broker Mosquitto local, monitor externo (para uso em ambiente aberto), caixa de som e smartphone atuando como roteador/hotspot Wi-Fi 2,4 GHz dedicado.

### 2.2 Tecnologias Utilizadas

- **C/C++ com Framework Arduino (ESP32):** desenvolvimento do firmware embarcado modular;
- **FreeRTOS:** gerenciamento concorrente de tarefas, filas (`xQueueCreate`, `xQueueSendFromISR`, `xQueueReceive`) e escalonamento com afinidade de núcleo (`xTaskCreatePinnedToCore`);
- **NVS Flash (`Preferences.h`):** persistência não volátil das credenciais Wi-Fi, IP do broker e tópico MQTT diretamente na memória interna do ESP32;
- **Protocolo MQTT 3.1.1 + Eclipse Mosquitto:** comunicação assíncrona leve no padrão *Publish/Subscribe* sobre TCP (porta `1883`) e WebSockets (porta `9001`), incluindo *Last Will and Testament* (**LWT**);
- **Web Serial API:** provisionamento dinâmico de Wi-Fi e IP do broker diretamente pelo navegador via USB, sem necessidade de recompilar o firmware;
- **HTML5, CSS3 e JavaScript ES Modules (sem dependências externas):** cliente MQTT 3.1.1 escrito do zero em JavaScript, engine rítmica a 60 FPS, ranking persistente em `localStorage` e modo placar em tela cheia;
- **Web Audio API (DSP em Web Worker):** análise espectral via FFT em três bandas de frequência (graves, médios e agudos), estimação de BPM por autocorrelação e geração automática de mapas de setas;
- **Node.js (v20+):** servidor local (`scripts/serve.mjs`) com inicialização automática do Mosquitto, detecção de IP Wi-Fi real (`/api/info`) e suíte de 12 testes unitários automatizados (`node --test`).

## 3. JUSTIFICATIVA DO PROJETO COMO SOFTWARE EM TEMPO REAL

O **Evil Dance** caracteriza-se como um **Sistema Embarcado de Tempo Real** porque a correção do sistema depende tanto da exatidão lógica (qual seta foi acionada) quanto do instante exato em que o evento é capturado, sinalizado e entregue ao motor rítmico. O sistema combina requisitos de **Tempo Real Rígido/Firme** na camada física embarcada com **Tempo Real Firme/Flexível** na camada de rede e julgamento musical:

1. **Captura Determinística por Interrupção (Zero Polling):** o acionamento dos quatro pads é tratado exclusivamente por Interrupções de Hardware (**ISRs**) na borda de descida (`FALLING`) alocadas em memória RAM de acesso rápido (`IRAM_ATTR`). Isso garante tempo de resposta na casa de microssegundos, sem depender do ciclo do `loop()` ou do estado da conexão Wi-Fi.
2. **Atuação Luminosa Imediata:** o acendimento do LED correspondente à seta ocorre diretamente no tratamento do evento físico, assegurando feedback tátil-visual instantâneo ao jogador independentemente de eventuais variações de latência na rede sem fio.
3. **Desacoplamento Produtor–Consumidor sem Variáveis Globais Compartilhadas:** a comunicação entre as ISRs (produtoras de eventos) e a tarefa de rede `TaskMQTT` (consumidora) é feita exclusivamente via **Fila FreeRTOS** (`xQueueSendFromISR` + `portYIELD_FROM_ISR`), evitando condições de corrida, *busy-waiting* e uso indevido de mutexes dentro de interrupções.
4. **Deadlines Firmes e Frescor da Informação (*Freshness*):** na engine rítmica, cada passo possui janelas simétricas e independentes da taxa de quadros (FPS): **Perfeito (`±130 ms`)**, **Muito bem (`±220 ms`)** e **Bom (`±280 ms`)**. Eventos entregues após o prazo perdem utilidade e resultam em perda de nota (*miss*). Além disso, mensagens retidas no broker são descartadas na recepção para impedir acionamentos obsoletos.
5. **Tolerância a Falhas e Monitoramento de Presença (LWT):** o uso de *Last Will and Testament* no tópico retido `str/ddr/status` permite à interface web detectar automaticamente quedas de energia ou perda de conectividade do ESP32, atualizando o indicador de hardware (`Online` / `Offline`) em tempo real sem travar o jogo.

## 4. VISÃO GERAL E ARQUITETURA DO SISTEMA

### 4.1 Fluxo Ponta a Ponta

O sistema opera segundo uma arquitetura desacoplada orientada a eventos:

```text
[Controlador de Mesa: 4 Pads + 4 LEDs]
        │  Contato com GND (borda FALLING)
        ▼
[ESP32 + FreeRTOS (Firmware Modular)]
  ├── ISRs (IRAM_ATTR): debounce 140 ms + filtro LOW + LED HIGH + xQueueSendFromISR()
  ├── TaskMQTT (Core 1): bloqueada na fila (0% CPU ociosa) → publica JSON + LWT
  └── loop(): atualização contínua dos LEDs + provisionamento Web Serial (NVS Flash)
        │  Wi-Fi 2,4 GHz · MQTT sobre TCP (porta 1883)
        ▼
[Broker Eclipse Mosquitto Local (auto-start via npm start)]
        │  MQTT sobre WebSockets (porta 9001)
        ▼
[Aplicação Web Evil Dance (Navegador · 60 FPS)]
  ├── Cliente MQTT 3.1.1 nativo em JS + indicador de presença ESP32
  ├── Web Audio API (DSP em Worker): estima BPM e gera fases em 3 estágios
  ├── Filtro anti-repique mecânico (320 ms na mesma seta)
  └── Modo Competição (60 s · Tim Maia) + Ranking Geral com Pódio em Tela Cheia
```

### 4.2 Contratos de Integração e Divisão da Equipe

A integração entre as três duplas foi formalizada por dois contratos:
- **Contrato Físico (Dupla 1 ↔ Dupla 2):** define o mapeamento exato dos 4 sensores em `INPUT_PULLUP`, da malha comum `GND` e dos 4 pinos de saída dos LEDs arcade (detalhado na Seção 6.1).
- **Contrato de Rede MQTT (Dupla 2 ↔ Dupla 3):** define as portas do broker (`1883` TCP e `9001` WebSockets) e os tópicos padronizados:

| Tópico MQTT | Publisher | Subscriber | Formato do Payload (JSON) | Finalidade |
| :--- | :--- | :--- | :--- | :--- |
| `str/ddr/passos` | ESP32 | Site Web | `{"seta":"UP","ts":14520}` | Entrega cada toque físico com direção e timestamp |
| `str/ddr/status` | ESP32 (LWT) | Site Web | `{"device":"ESP32","status":"online","ip":"10.x.x.x"}` / `"offline"` | Monitoramento de presença retido (Last Will) |

## 5. ESPECIFICAÇÃO DAS TAREFAS DE TEMPO REAL

A tabela a seguir resume as principais tarefas e rotinas concorrentes do sistema:

| Tarefa / Rotina | Criticidade | Ativação | Prioridade / Núcleo | Deadline / Janela | Comunicação |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `isrGenerica` (4 ISRs) | Máxima | Interrupção (`FALLING`) | Hardware ISR (`IRAM_ATTR`) | < 1 ms | `xQueueSendFromISR` → `filaPassos` |
| `TaskMQTT` | Alta | Esporádica (Fila) | Prioridade 2 · Core 1 | < 50 ms (LAN) | `xQueueReceive(filaPassos)` → MQTT |
| `loop()` (LEDs + Serial) | Média | Periódica (`10 ms`) | Prioridade 1 · Core 1 | 10 ms | GPIO direto + NVS Flash |
| Engine Web + DSP | Alta (Firme) | `requestAnimationFrame` + Eventos WS | Thread principal + Web Worker | `±130 / ±220 / ±280 ms` | WebSockets (`9001`) + Web Audio |

### 5.1 Captura de Toques nos Pads (`isrGenerica` – 4 ISRs)
Rotina crítica executada diretamente na borda de descida (`FALLING`) dos pinos `D15`, `D18`, `D5` e `D4`.
- **Criticidade:** Máxima (a perda de um evento compromete o combo e a pontuação do jogador).
- **Tipo de Ativação:** Interrupção Assíncrona de Hardware (`attachInterrupt`).
- **Periodicidade:** Esporádica com intervalo mínimo de **140 ms** por seta (debounce temporal na ISR + verificação elétrica `digitalRead(pino) == LOW` contra ruído).
- **Tempo de Computação:** Inferior a `1 ms`; acende o LED correspondente imediatamente, monta a struct `EventoPasso_t` (`direcao` e `timestamp`) e envia para `filaPassos` via `xQueueSendFromISR()`, solicitando troca imediata de contexto (`portYIELD_FROM_ISR()`).

### 5.2 Publicação MQTT e Monitoramento LWT (`TaskMQTT`)
Tarefa FreeRTOS dedicada à pilha de comunicação sem fio, isolando totalmente o protocolo de rede da captura física.
- **Criticidade:** Alta (garante a entrega de baixo atraso dos passos ao navegador).
- **Tipo de Ativação:** Esporádica, bloqueada em `xQueueReceive(filaPassos, &evento, pdMS_TO_TICKS(30))` (consumo mínimo de CPU em repouso).
- **Prioridade e Núcleo:** Prioridade `2`, fixada no **Core 1** (`xTaskCreatePinnedToCore`, pilha de 4096 bytes).
- **Dependências:** Consome `filaPassos` e depende da conectividade Wi-Fi STA e do broker Mosquitto. Em caso de queda de rede, reconecta automaticamente e republica o status retido `online` em `str/ddr/status`.

### 5.3 Atuação Determinística dos 4 LEDs e Provisionamento Serial (`loop`)
Mantém o comportamento visual de botão arcade (o LED permanece aceso enquanto a mão pressiona o pad e apaga instantaneamente ao soltar) e escuta comandos JSON `CFG:{...}` vindos da porta USB (Web Serial).
- **Criticidade:** Moderada.
- **Tipo de Ativação:** Periódica via `vTaskDelay(pdMS_TO_TICKS(10))` (100 Hz).
- **Dependências:** Quando recebe uma nova configuração via Web Serial, persiste os dados na Flash NVS (`storage.cpp`) e aciona `networkAplicarNovaConfig()`, retornando marcadores de status (`STATUS:WIFI_CONNECTING`, `STATUS:WIFI_OK:<ip>`, `STATUS:WIFI_FAIL`) em tempo real para o navegador.

### 5.4 Engine Rítmica, Análise de Áudio (DSP) e Filtro Anti-Repique (Web)
No navegador, o processamento pesado de FFT e detecção de batidas roda de forma isolada em um **Web Worker** (`analysis-worker.js`), evitando travamentos na renderização a 60 FPS.
- **Sincronização de Áudio:** utiliza o relógio de hardware do `AudioContext` (`outputTime()`), com controle fino de compensação de atraso (`-250 ms` a `+250 ms`).
- **Proteção Anti-Clique Fantasma (`320 ms`):** como os pads de alumínio e EVA podem gerar repique mecânico ao soltar a mão, o método `Game.press()` ignora pulsos duplicados na mesma seta em menos de `320 ms` quando não há nota válida na janela, preservando o combo do jogador sem bloquear notas reais.

## 6. IMPLEMENTAÇÃO DE HARDWARE E SOFTWARE

### 6.1 Hardware e Tabela de Pinout Oficial

Cada pad do controlador de mesa funciona como uma chave normalmente aberta (NA): tiras de EVA mantêm a tampa de alumínio separada da base em repouso (`HIGH`, 3,3 V via `INPUT_PULLUP`). Ao pressionar com a mão, o alumínio da tampa toca a base ligada ao `GND` comum, derrubando o pino para `0 V` (`LOW`) e disparando a interrupção. Os fios de cobre são fixados às abas de 4 cm pela técnica sanduíche com fita isolante, e as laterais são isoladas para evitar curtos acidentais.

| Função | Cor Oficial (LED e Tela) | Modo GPIO | Pino no ESP32 |
| :--- | :--- | :--- | :--- |
| Terra comum (`GND`) | Malha das 4 bases + cátodos dos LEDs | Referência `0 V` | `GND` |
| Seta CIMA (`UP`) | Verde (`#22e564`) | `INPUT_PULLUP` / `OUTPUT` | `D15` (Entrada) · `D19` (LED) |
| Seta BAIXO (`DOWN`) | Vermelho (`#ff3b3b`) | `INPUT_PULLUP` / `OUTPUT` | `D18` (Entrada) · `D22` (LED) |
| Seta ESQUERDA (`LEFT`) | Azul (`#2997ff`) | `INPUT_PULLUP` / `OUTPUT` | `D5` (Entrada) · `D23` (LED) |
| Seta DIREITA (`RIGHT`) | Amarelo (`#ffd60a`) | `INPUT_PULLUP` / `OUTPUT` | `D4` (Entrada) · `D21` (LED) |
| Provisionamento USB | Web Serial (`115200 baud`) | UART0 + Flash NVS | Porta USB |

### 6.2 Organização Modular do Firmware ESP32

Atendendo às boas práticas de engenharia de software embarcado, o firmware foi refatorado de um arquivo único para uma **arquitetura modular** em `esp32/DancePad_ESP32/`, totalmente compatível com a Arduino IDE:

```text
esp32/DancePad_ESP32/
├── DancePad_ESP32.ino   # Orquestração limpa (~47 linhas): apenas setup() e loop()
├── config.h             # Pinout oficial, constantes de debounce (140 ms), fila e tópicos MQTT
├── types.h              # Enum DirecaoSeta e structs EventoPasso_t e ConfigRede_t
├── hardware.h / .cpp    # Configuração GPIO, 4 ISRs em IRAM_ATTR, fila FreeRTOS e controle dos LEDs
├── storage.h / .cpp     # Persistência NVS (Preferences) e parser de configuração Web Serial
└── network.h / .cpp     # Wi-Fi STA, cliente MQTT com LWT (str/ddr/status) e TaskMQTT FreeRTOS
```

Essa separação isola completamente o código de baixo nível dependente de hardware (`hardware.*`) da camada de comunicação (`network.*`) e da persistência (`storage.*`), facilitando manutenção, leitura técnica e testes isolados.

### 6.3 Broker Mosquitto Local, Interface Web e Testes Automatizados

No lado do computador anfitrião, a arquitetura do projeto (`Dance-Pad`) divide-se em módulos independentes:
- **Servidor e Automação (`scripts/serve.mjs`):** ao executar `npm start`, o script sobe a aplicação web em `http://localhost:4173`, expõe `/api/info` com o IP real da interface Wi-Fi (ignorando adaptadores virtuais/WSL) e inicia o **Eclipse Mosquitto** automaticamente nas portas `1883` (TCP) e `9001` (WebSockets). Caso o serviço padrão do Windows esteja ocupando `127.0.0.1:1883`, o script gera dinamicamente o bind diretamente no IP Wi-Fi da máquina.
- **Provisionamento Web Serial Resiliente (`src/app.js`):** ao gravar Wi-Fi e IP do broker via USB pelo navegador, o cliente libera os sinais `DTR/RTS`, aguarda o tempo de inicialização do ESP32 (~2,2 s) antes de transmitir `CFG:{...}`, realiza reenvio automático caso não haja confirmação em 3,5 s e exibe em tempo real o status da conexão Wi-Fi do microcontrolador.
- **Interface de Alto Contraste para Local Aberto (`index.html`, `css/addons.css`):** pista em preto profundo (`#05080f`) com setas sólidas de borda branca grossa exatamente nas 4 cores dos LEDs físicos (`← Azul`, `↑ Verde`, `↓ Vermelho`, `→ Amarelo` com ícone escuro para máxima legibilidade sob luz natural).
- **Modo Competição (60 s) e Ranking em Destaque:** utiliza a faixa oficial *Não Quero Dinheiro (Só Quero Amar)* – Tim Maia (além de outras faixas salvas e importação por botão ou arrastar-e-soltar de qualquer MP3/WAV/OGG). A partida progride em 3 fases com alertas animados na pista (**Fase 1 · Aquecimento**, **Fase 2 · Acelerando!** e **Fase 3 · Sprint Final!**), culminando em uma animação de posição no ranking e em um **Modo Placar em Tela Cheia** com Pódio Top 3 para exibição contínua no monitor do estande.
- **Qualidade e Testes Automatizados (`tests/*.test.mjs`):** 12 testes unitários executados via `npm test` validam o pipeline DSP (Forró, Samba, Funk e silêncios), simetria das janelas de julgamento, sistema de pontuação/combo, codec MQTT 3.1.1, `InputRouter`, ranking e geração das 3 fases progressivas.

### 6.4 Manual Rápido de Instalação e Operação

**Repositório oficial do código-fonte:** [https://github.com/ArthurVieiradeLacerdaDev/Dance-Pad](https://github.com/ArthurVieiradeLacerdaDev/Dance-Pad)

**Passo a passo para execução:**
1. **Gravação do Firmware (uma única vez):** abra `esp32/DancePad_ESP32/DancePad_ESP32.ino` na Arduino IDE (com a biblioteca *PubSubClient* instalada), selecione a placa ESP32 e faça o upload em `115200` ou `460800` baud.
2. **Rede dedicada:** conecte o notebook a um hotspot Wi-Fi `2,4 GHz` (recomendado usar roteamento do celular em feiras para evitar bloqueios de porta em redes públicas).
3. **Inicialização do sistema:** no diretório do projeto, execute:
   ```bash
   npm start
   ```
   O servidor exibirá `http://localhost:4173` e iniciará automaticamente o broker Mosquitto (`1883` / `9001`).
4. **Configuração Dinâmica do ESP32 (Web Serial):** abra `http://localhost:4173` no Chrome/Edge, clique em **MQTT** → **💻 Mosquitto Local (WS)** → **Conectar**. Em seguida, informe o SSID e a senha do Wi-Fi `2,4 GHz`, confira o IP detectado automaticamente e clique em **🔌 Gravar no ESP32 via USB**. Assim que o badge superior mudar para **`ESP32: Online 🟢`**, o controlador está pronto para jogar.
5. **Execução da suíte de testes:**
   ```bash
   npm test
   npm run check
   ```

## 7. CONCLUSÃO

O desenvolvimento do **Evil Dance** demonstrou na prática como princípios fundamentais de **Software em Tempo Real** — interrupções de hardware, filas seguras para ISR no FreeRTOS, atuação determinística de periféricos, comunicação desacoplada *Publish/Subscribe* com LWT e janelas temporais calibradas — viabilizam a construção de um sistema interativo robusto, responsivo e de baixo custo.

Durante a integração física e os testes em ambiente real, diversos desafios práticos de engenharia foram identificados e solucionados de forma definitiva: a migração para malha `GND` sólida e filtragem na ISR para eliminar disparos por capacitância; a trava anti-repique de `320 ms` no motor de jogo para absorver cliques fantasmas do alumínio sem quebrar combos; o controle de temporização DTR/RTS no Web Serial para respeitar o boot do ESP32; a detecção automática de IP Wi-Fi real ignorando adaptadores virtuais WSL; a resolução automática de conflitos de porta do Mosquitto no Windows; e a refatoração do firmware em módulos `.h/.cpp` com responsabilidades claras.

O resultado é um protótipo completo, validado por 12 testes automatizados e pronto para demonstração ao vivo na ExpoIoT, unindo rigor técnico da disciplina de STR a uma experiência lúdica e envolvente para o público.

## 8. REFERÊNCIAS

- **ESPRESSIF SYSTEMS.** *ESP-IDF Programming Guide: Hardware Interrupts & NVS Flash*. Disponível em: https://docs.espressif.com/projects/esp-idf/en/latest/esp32/. Acesso em: dez. 2026.
- **FREERTOS.** *FreeRTOS Real-Time Kernel Documentation: Tasks, Queues and Interrupt Management*. Disponível em: https://www.freertos.org/Documentation/00-Overview. Acesso em: dez. 2026.
- **ECLIPSE FOUNDATION.** *Eclipse Mosquitto: An Open Source MQTT Broker Documentation*. Disponível em: https://mosquitto.org/documentation/. Acesso em: dez. 2026.
- **OASIS.** *MQTT Version 3.1.1 Specification*. Disponível em: https://docs.oasis-open.org/mqtt/mqtt/v3.1.1/os/mqtt-v3.1.1-os.html. Acesso em: dez. 2026.
- **W3C / MDN WEB DOCS.** *Web Audio API & Web Serial API Documentation*. Disponível em: https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API. Acesso em: dez. 2026.
- **REPOSITÓRIO OFICIAL DO PROJETO.** *Evil Dance — Dance-Pad (UFC / STR)*. Disponível em: https://github.com/ArthurVieiradeLacerdaDev/Dance-Pad. Acesso em: dez. 2026.
