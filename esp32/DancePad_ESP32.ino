#include <WiFi.h>
#include <PubSubClient.h>
#include <Preferences.h>

// =================================================================
// 1. CONFIGURAÇÕES 100% DINÂMICAS (MEMÓRIA FLASH NVS)
// =================================================================
// ZERO valores fixos no código! Tudo vem exclusivamente do site Web.
Preferences prefs;

String wifi_ssid     = "";
String wifi_password = "";
String mqtt_broker   = "";
int    mqtt_port     = 1883;
String topic_passos  = "str/ddr/passos";

// Pinagem oficial:
#define PIN_UP     15  // D15 -> Cima
#define PIN_DOWN   18  // D18 -> Baixo
#define PIN_RIGHT   4  // D4  -> Direita
#define PIN_LEFT    5  // D5  -> Esquerda

// =================================================================
// 2. ESTRUTURAS DO FREERTOS (REGRAS DO PROF. EVILASIO)
// =================================================================
enum DirecaoSeta { SETA_UP = 0, SETA_DOWN = 1, SETA_LEFT = 2, SETA_RIGHT = 3 };

typedef struct {
  DirecaoSeta direcao;
  uint32_t    timestamp;
} EventoPasso_t;

QueueHandle_t filaPassos = NULL;
volatile uint32_t ultimoClique[4] = {0, 0, 0, 0};
const char* NOMES_SETAS[] = { "UP", "DOWN", "LEFT", "RIGHT" };

// =================================================================
// 3. INTERRUPÇÕES DE HARDWARE (ISRs) COM FILTRAGEM ANTI-RUÍDO
// =================================================================
void IRAM_ATTR isrGenerica(DirecaoSeta dir, uint8_t pino) {
  uint32_t agora = xTaskGetTickCountFromISR() * portTICK_PERIOD_MS;
  if (agora - ultimoClique[dir] > 140) {
    if (digitalRead(pino) == LOW) {
      ultimoClique[dir] = agora;
      EventoPasso_t ev = { dir, agora };
      BaseType_t xHigherPriorityTaskWoken = pdFALSE;
      xQueueSendFromISR(filaPassos, &ev, &xHigherPriorityTaskWoken);
      if (xHigherPriorityTaskWoken) {
        portYIELD_FROM_ISR();
      }
    }
  }
}

void IRAM_ATTR isrUp()    { isrGenerica(SETA_UP, PIN_UP); }
void IRAM_ATTR isrDown()  { isrGenerica(SETA_DOWN, PIN_DOWN); }
void IRAM_ATTR isrLeft()  { isrGenerica(SETA_LEFT, PIN_LEFT); }
void IRAM_ATTR isrRight() { isrGenerica(SETA_RIGHT, PIN_RIGHT); }

// =================================================================
// 4. CLIENTE MQTT E TAREFAS FREERTOS
// =================================================================
WiFiClient espClient;
PubSubClient mqttClient(espClient);

void conectarWiFi() {
  if (wifi_ssid.length() == 0) return;

  Serial.print("[Wi-Fi] Conectando à rede: ");
  Serial.println(wifi_ssid);
  WiFi.disconnect();
  delay(100);
  WiFi.mode(WIFI_STA);
  WiFi.begin(wifi_ssid.c_str(), wifi_password.c_str());

  int tentativas = 0;
  while (WiFi.status() != WL_CONNECTED && tentativas < 25) {
    delay(400);
    Serial.print(".");
    tentativas++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\n[Wi-Fi] Conectado com sucesso!");
    Serial.print("[Wi-Fi] IP do ESP32: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("\n[Wi-Fi] Não foi possível conectar. Ajuste os dados no formulário do site Web!");
  }
}

void reconectarMQTT() {
  if (wifi_ssid.length() == 0 || mqtt_broker.length() == 0) return;

  if (WiFi.status() != WL_CONNECTED) {
    conectarWiFi();
    return;
  }
  while (!mqttClient.connected()) {
    String clientId = "ESP32-DDR-" + String(random(0xffff), HEX);
    Serial.print("[MQTT] Conectando ao Broker (");
    Serial.print(mqtt_broker);
    Serial.print(")... ");
    if (mqttClient.connect(clientId.c_str())) {
      Serial.println("CONECTADO COM SUCESSO!");
    } else {
      Serial.print("Falhou (rc=");
      Serial.print(mqttClient.state());
      Serial.println("). Tentando em 1.5s...");
      vTaskDelay(pdMS_TO_TICKS(1500));
      break;
    }
  }
}

void TaskMQTT(void* pvParameters) {
  EventoPasso_t evento;
  char payload[64];

  for (;;) {
    // Se ainda não tiver configuração salva, fica dormindo esperando o formulário do site
    if (wifi_ssid.length() == 0 || mqtt_broker.length() == 0) {
      vTaskDelay(pdMS_TO_TICKS(500));
      continue;
    }

    if (!mqttClient.connected()) {
      reconectarMQTT();
    }
    mqttClient.loop();

    if (xQueueReceive(filaPassos, &evento, pdMS_TO_TICKS(30)) == pdTRUE) {
      snprintf(payload, sizeof(payload), "{\"seta\":\"%s\",\"ts\":%lu}",
               NOMES_SETAS[evento.direcao], evento.timestamp);

      Serial.println("----------------------------------------------");
      Serial.print("🎯 Seta: ");
      Serial.print(NOMES_SETAS[evento.direcao]);
      Serial.print(" | Payload: ");
      Serial.println(payload);
      Serial.println("----------------------------------------------");

      mqttClient.publish(topic_passos.c_str(), payload);
    }
  }
}

// =================================================================
// 5. PROCESSADOR DE CONFIGURAÇÃO DINÂMICA (VIA WEB SERIAL USB)
// =================================================================
String extrairCampo(String json, String chave) {
  String busca = "\"" + chave + "\":\"";
  int inicio = json.indexOf(busca);
  if (inicio == -1) return "";
  inicio += busca.length();
  int fim = json.indexOf("\"", inicio);
  if (fim == -1) return "";
  return json.substring(inicio, fim);
}

void processarConfigSerial(String linha) {
  linha.trim();
  if (!linha.startsWith("CFG:")) return;
  String json = linha.substring(4);
  Serial.println("\n⚙️ [CONFIG] Recebida nova configuração do Site Web!");

  String novoSsid   = extrairCampo(json, "ssid");
  String novaPass   = extrairCampo(json, "pass");
  String novoBroker = extrairCampo(json, "broker");
  String novoTopic  = extrairCampo(json, "topic");

  if (novoSsid.length() > 0) wifi_ssid = novoSsid;
  if (novaPass.length() > 0) wifi_password = novaPass;
  if (novoBroker.length() > 0) mqtt_broker = novoBroker;
  if (novoTopic.length() > 0) topic_passos = novoTopic;

  // Grava permanentemente na memória Flash NVS
  prefs.begin("dancepad", false);
  prefs.putString("ssid", wifi_ssid);
  prefs.putString("pass", wifi_password);
  prefs.putString("broker", mqtt_broker);
  prefs.putString("topic", topic_passos);
  prefs.end();

  Serial.println("💾 [FLASH] Salvo com sucesso na memória interna do ESP32:");
  Serial.print("   - Wi-Fi SSID : "); Serial.println(wifi_ssid);
  Serial.print("   - Broker MQTT: "); Serial.println(mqtt_broker);
  Serial.print("   - Tópico     : "); Serial.println(topic_passos);

  // Aplica e conecta imediatamente
  mqttClient.disconnect();
  mqttClient.setServer(mqtt_broker.c_str(), mqtt_port);
  conectarWiFi();
  reconectarMQTT();
}

// =================================================================
// 6. SETUP E INICIALIZAÇÃO
// =================================================================
void setup() {
  Serial.begin(115200);
  delay(1000);
  Serial.println("\n🎮 INICIANDO DANCE-PAD ARCADE (100% Dinâmico via Web)");

  // Lê o que estiver salvo na memória Flash permanente
  prefs.begin("dancepad", true);
  wifi_ssid     = prefs.getString("ssid", "");
  wifi_password = prefs.getString("pass", "");
  mqtt_broker   = prefs.getString("broker", "");
  topic_passos  = prefs.getString("topic", "str/ddr/passos");
  prefs.end();

  pinMode(PIN_UP, INPUT_PULLUP);
  pinMode(PIN_DOWN, INPUT_PULLUP);
  pinMode(PIN_LEFT, INPUT_PULLUP);
  pinMode(PIN_RIGHT, INPUT_PULLUP);

  attachInterrupt(digitalPinToInterrupt(PIN_UP), isrUp, FALLING);
  attachInterrupt(digitalPinToInterrupt(PIN_DOWN), isrDown, FALLING);
  attachInterrupt(digitalPinToInterrupt(PIN_LEFT), isrLeft, FALLING);
  attachInterrupt(digitalPinToInterrupt(PIN_RIGHT), isrRight, FALLING);

  filaPassos = xQueueCreate(16, sizeof(EventoPasso_t));

  // Cria a Tarefa FreeRTOS no Core 1
  xTaskCreatePinnedToCore(
    TaskMQTT,
    "TaskMQTT",
    4096,
    NULL,
    2,
    NULL,
    1
  );

  // Se não tiver nada salvo na Flash ainda:
  if (wifi_ssid.length() == 0 || mqtt_broker.length() == 0) {
    Serial.println("\n⚠️ [MEMÓRIA LIMPA - AGUARDANDO CONFIGURAÇÃO]");
    Serial.println("Nenhuma rede cadastrada. Abra o site http://localhost:4173 e envie os dados pelo formulário!");
  } else {
    Serial.println("📋 Configurações carregadas da memória Flash:");
    Serial.print("   - Wi-Fi : "); Serial.println(wifi_ssid);
    Serial.print("   - Broker: "); Serial.println(mqtt_broker);
    Serial.print("   - Tópico: "); Serial.println(topic_passos);
    mqttClient.setServer(mqtt_broker.c_str(), mqtt_port);
    conectarWiFi();
  }
}

void loop() {
  // Escuta comandos vindos do Site Web via USB
  if (Serial.available()) {
    String linha = Serial.readStringUntil('\n');
    processarConfigSerial(linha);
  }
  vTaskDelay(pdMS_TO_TICKS(50));
}
