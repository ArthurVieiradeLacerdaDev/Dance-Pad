#include <WiFi.h>
#include <PubSubClient.h>
#include <Preferences.h>

// =================================================================
// 1. CONFIGURAÇÕES 100% DINÂMICAS (MEMÓRIA FLASH NVS)
// =================================================================
Preferences prefs;

String wifi_ssid     = "";
String wifi_password = "";
String mqtt_broker   = "";
int    mqtt_port     = 1883;
String topic_passos  = "str/ddr/passos";

bool wifiConectando  = false;

// Pinagem oficial:
#define PIN_UP     15  // D15 -> Seta Cima
#define PIN_DOWN   18  // D18 -> Seta Baixo
#define PIN_RIGHT   4  // D4  -> Seta Direita
#define PIN_LEFT    5  // D5  -> Seta Esquerda

// Pinos dos LEDs de cada seta:
#define LED_UP     19  // D19 -> LED Cima
#define LED_DOWN   22  // D22 -> LED Baixo
#define LED_RIGHT  21  // D21 -> LED Direita
#define LED_LEFT   23  // D23 -> LED Esquerda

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
      // Acende o LED da respectiva seta imediatamente:
      if (dir == SETA_UP)    digitalWrite(LED_UP, HIGH);
      if (dir == SETA_DOWN)  digitalWrite(LED_DOWN, HIGH);
      if (dir == SETA_LEFT)  digitalWrite(LED_LEFT, HIGH);
      if (dir == SETA_RIGHT) digitalWrite(LED_RIGHT, HIGH);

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
  if (wifi_ssid.length() == 0 || wifiConectando) return;
  wifiConectando = true;

  Serial.println("\n----------------------------------------------");
  Serial.print("[Wi-Fi] Conectando à rede: ");
  Serial.println(wifi_ssid);

  WiFi.disconnect(true);
  delay(200);
  WiFi.mode(WIFI_STA);
  WiFi.begin(wifi_ssid.c_str(), wifi_password.c_str());

  int tentativas = 0;
  while (WiFi.status() != WL_CONNECTED && tentativas < 30) {
    delay(400);
    Serial.print(".");
    tentativas++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\n[Wi-Fi] CONECTADO COM SUCESSO!");
    Serial.print("[Wi-Fi] IP obtido pelo ESP32: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("\n[Wi-Fi] FALHA NA CONEXÃO!");
    Serial.println("Dicas: verifique a senha digitada ou use a rede 2.4GHz.");
  }
  Serial.println("----------------------------------------------");
  wifiConectando = false;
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
    const char* willTopic = "str/ddr/status";
    const char* willMsg   = "{\"device\":\"ESP32\",\"status\":\"offline\"}";

    if (mqttClient.connect(clientId.c_str(), willTopic, 0, true, willMsg)) {
      Serial.println("CONECTADO COM SUCESSO!");

      // Notifica o jogo Web que o ESP32 está ONLINE (mensagem retida)
      char statusMsg[96];
      snprintf(statusMsg, sizeof(statusMsg),
               "{\"device\":\"ESP32\",\"status\":\"online\",\"ip\":\"%s\"}",
               WiFi.localIP().toString().c_str());
      mqttClient.publish(willTopic, statusMsg, true);
    } else {
      Serial.print("Falhou (rc=");
      Serial.print(mqttClient.state());
      Serial.println("). Tentando em 2s...");
      vTaskDelay(pdMS_TO_TICKS(2000));
      break;
    }
  }
}

void TaskMQTT(void* pvParameters) {
  EventoPasso_t evento;
  char payload[64];

  for (;;) {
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
  Serial.println("\n⚙️ [CONFIG] Nova configuração recebida do Site Web!");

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

  // Aplica novo broker e inicia conexão imediata para dar feedback na USB
  mqttClient.disconnect();
  mqttClient.setServer(mqtt_broker.c_str(), mqtt_port);
  
  Serial.println("STATUS:WIFI_CONNECTING");
  conectarWiFi();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("STATUS:WIFI_OK:");
    Serial.println(WiFi.localIP());
    reconectarMQTT();
    if (mqttClient.connected()) {
      Serial.println("STATUS:MQTT_OK");
    }
  } else {
    Serial.println("STATUS:WIFI_FAIL");
  }
}

// =================================================================
// 6. SETUP E INICIALIZAÇÃO
// =================================================================
void setup() {
  Serial.begin(115200);
  delay(1000);
  Serial.println("\n🎮 INICIANDO DANCE-PAD ARCADE (Configuração Dinâmica)");

  // Lê configurações da memória Flash NVS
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

  // Configura os 4 pinos dos LEDs como saída e inicia todos apagados
  pinMode(LED_UP, OUTPUT);    digitalWrite(LED_UP, LOW);
  pinMode(LED_DOWN, OUTPUT);  digitalWrite(LED_DOWN, LOW);
  pinMode(LED_LEFT, OUTPUT);  digitalWrite(LED_LEFT, LOW);
  pinMode(LED_RIGHT, OUTPUT); digitalWrite(LED_RIGHT, LOW);

  attachInterrupt(digitalPinToInterrupt(PIN_UP), isrUp, FALLING);
  attachInterrupt(digitalPinToInterrupt(PIN_DOWN), isrDown, FALLING);
  attachInterrupt(digitalPinToInterrupt(PIN_LEFT), isrLeft, FALLING);
  attachInterrupt(digitalPinToInterrupt(PIN_RIGHT), isrRight, FALLING);

  filaPassos = xQueueCreate(16, sizeof(EventoPasso_t));

  if (mqtt_broker.length() > 0) {
    mqttClient.setServer(mqtt_broker.c_str(), mqtt_port);
  }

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

  if (wifi_ssid.length() == 0 || mqtt_broker.length() == 0) {
    Serial.println("\n⚠️ [MEMÓRIA LIMPA - AGUARDANDO CONFIGURAÇÃO]");
    Serial.println("Envie os dados pelo formulário do site Web!");
  } else {
    Serial.println("📋 Configurações carregadas da Flash:");
    Serial.print("   - Wi-Fi : "); Serial.println(wifi_ssid);
    Serial.print("   - Broker: "); Serial.println(mqtt_broker);
    Serial.print("   - Tópico: "); Serial.println(topic_passos);
  }
}

void loop() {
  if (Serial.available()) {
    String linha = Serial.readStringUntil('\n');
    processarConfigSerial(linha);
  }

  // Cada LED fica LIGADO enquanto a sua respectiva seta estiver apertada (LOW)
  // No milissegundo em que você solta o botão, o LED apaga na hora!
  digitalWrite(LED_UP,    (digitalRead(PIN_UP)    == LOW) ? HIGH : LOW);
  digitalWrite(LED_DOWN,  (digitalRead(PIN_DOWN)  == LOW) ? HIGH : LOW);
  digitalWrite(LED_LEFT,  (digitalRead(PIN_LEFT)  == LOW) ? HIGH : LOW);
  digitalWrite(LED_RIGHT, (digitalRead(PIN_RIGHT) == LOW) ? HIGH : LOW);

  vTaskDelay(pdMS_TO_TICKS(10));
}
