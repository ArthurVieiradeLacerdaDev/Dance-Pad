/*
 * Evil Dance — Firmware Modular ESP32 (Software em Tempo Real - UFC)
 * Arquitetura dividida por responsabilidade:
 *   - config.h   : Pinout oficial (4 sensores + 4 LEDs) e constantes
 *   - types.h    : Tipos compartilhados (EventoPasso_t, ConfigRede_t)
 *   - hardware.* : ISRs em IRAM com debounce, fila FreeRTOS e controle dos LEDs
 *   - storage.*  : Persistência em Flash NVS (Preferences) e parser Web Serial
 *   - network.*  : Wi-Fi STA, MQTT com LWT (str/ddr/status) e TaskMQTT FreeRTOS
 */

#include "config.h"
#include "types.h"
#include "hardware.h"
#include "storage.h"
#include "network.h"

static ConfigRede_t configRede;

void setup() {
  Serial.begin(SERIAL_BAUD_RATE);
  delay(1000);
  Serial.println("\n🎮 INICIANDO EVIL DANCE — CONTROLADOR ARCADE (Firmware Modular)");

  storageCarregarConfig(configRede);
  hardwareInit();
  networkInit(&configRede);

  if (configRede.wifiSsid.length() == 0 || configRede.mqttBroker.length() == 0) {
    Serial.println("\n⚠️ [MEMÓRIA LIMPA - AGUARDANDO CONFIGURAÇÃO]");
    Serial.println("Envie os dados pelo formulário do site Web (Web Serial)!");
  } else {
    Serial.println("📋 Configurações carregadas da Flash NVS:");
    Serial.print("   - Wi-Fi : "); Serial.println(configRede.wifiSsid);
    Serial.print("   - Broker: "); Serial.println(configRede.mqttBroker);
    Serial.print("   - Tópico: "); Serial.println(configRede.topicPassos);
  }
}

void loop() {
  if (Serial.available()) {
    String linha = Serial.readStringUntil('\n');
    if (storageProcessarLinhaSerial(linha, configRede)) {
      networkAplicarNovaConfig();
    }
  }

  hardwareAtualizarLeds();
  vTaskDelay(pdMS_TO_TICKS(10));
}
