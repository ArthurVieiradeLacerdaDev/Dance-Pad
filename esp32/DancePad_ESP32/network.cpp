#include "network.h"
#include "config.h"
#include "hardware.h"
#include <WiFi.h>
#include <PubSubClient.h>

static WiFiClient espClient;
static PubSubClient mqttClient(espClient);
static ConfigRede_t* redeConfig = nullptr;
static volatile bool wifiConectando = false;

static void conectarWiFi() {
  if (!redeConfig || redeConfig->wifiSsid.length() == 0 || wifiConectando) return;
  wifiConectando = true;

  Serial.println("\n----------------------------------------------");
  Serial.print("[Wi-Fi] Conectando à rede: ");
  Serial.println(redeConfig->wifiSsid);

  WiFi.disconnect(true);
  delay(200);
  WiFi.mode(WIFI_STA);
  WiFi.begin(redeConfig->wifiSsid.c_str(), redeConfig->wifiPassword.c_str());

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

static void reconectarMQTT() {
  if (!redeConfig || redeConfig->wifiSsid.length() == 0 || redeConfig->mqttBroker.length() == 0) return;

  if (WiFi.status() != WL_CONNECTED) {
    conectarWiFi();
    return;
  }

  while (!mqttClient.connected()) {
    String clientId = "ESP32-DDR-" + String(random(0xffff), HEX);
    Serial.print("[MQTT] Conectando ao Broker (");
    Serial.print(redeConfig->mqttBroker);
    Serial.print(")... ");

    const char* willMsg = "{\"device\":\"ESP32\",\"status\":\"offline\"}";

    if (mqttClient.connect(clientId.c_str(), STATUS_TOPIC, 0, true, willMsg)) {
      Serial.println("CONECTADO COM SUCESSO!");

      char statusMsg[96];
      snprintf(statusMsg, sizeof(statusMsg),
               "{\"device\":\"ESP32\",\"status\":\"online\",\"ip\":\"%s\"}",
               WiFi.localIP().toString().c_str());
      mqttClient.publish(STATUS_TOPIC, statusMsg, true);
    } else {
      Serial.print("Falhou (rc=");
      Serial.print(mqttClient.state());
      Serial.println("). Tentando em 2s...");
      vTaskDelay(pdMS_TO_TICKS(2000));
      break;
    }
  }
}

static void TaskMQTT(void* pvParameters) {
  (void)pvParameters;
  EventoPasso_t evento;
  char payload[64];
  QueueHandle_t filaPassos = hardwareObterFilaPassos();

  for (;;) {
    if (!redeConfig || redeConfig->wifiSsid.length() == 0 || redeConfig->mqttBroker.length() == 0) {
      vTaskDelay(pdMS_TO_TICKS(500));
      continue;
    }

    if (!mqttClient.connected()) {
      reconectarMQTT();
    }
    mqttClient.loop();

    if (filaPassos && xQueueReceive(filaPassos, &evento, pdMS_TO_TICKS(30)) == pdTRUE) {
      snprintf(payload, sizeof(payload), "{\"seta\":\"%s\",\"ts\":%lu}",
               nomeDaSeta(evento.direcao), evento.timestamp);

      Serial.println("----------------------------------------------");
      Serial.print("🎯 Seta: ");
      Serial.print(nomeDaSeta(evento.direcao));
      Serial.print(" | Payload: ");
      Serial.println(payload);
      Serial.println("----------------------------------------------");

      mqttClient.publish(redeConfig->topicPassos.c_str(), payload);
    }
  }
}

void networkInit(ConfigRede_t* configPtr) {
  redeConfig = configPtr;
  if (redeConfig && redeConfig->mqttBroker.length() > 0) {
    mqttClient.setServer(redeConfig->mqttBroker.c_str(), redeConfig->mqttPort);
  }

  // Cria a tarefa esporádica de rede no Core 1
  xTaskCreatePinnedToCore(
    TaskMQTT,
    "TaskMQTT",
    4096,
    nullptr,
    2,
    nullptr,
    1
  );
}

void networkAplicarNovaConfig() {
  if (!redeConfig) return;
  mqttClient.disconnect();
  mqttClient.setServer(redeConfig->mqttBroker.c_str(), redeConfig->mqttPort);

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
