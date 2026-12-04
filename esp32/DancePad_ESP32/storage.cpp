#include "storage.h"
#include "config.h"
#include <Preferences.h>

static Preferences prefs;

static String extrairCampoJson(const String& json, const String& chave) {
  String busca = "\"" + chave + "\":\"";
  int inicio = json.indexOf(busca);
  if (inicio == -1) return "";
  inicio += busca.length();
  int fim = json.indexOf("\"", inicio);
  if (fim == -1) return "";
  return json.substring(inicio, fim);
}

void storageCarregarConfig(ConfigRede_t& config) {
  prefs.begin(NVS_NAMESPACE, true);
  config.wifiSsid     = prefs.getString("ssid", "");
  config.wifiPassword = prefs.getString("pass", "");
  config.mqttBroker   = prefs.getString("broker", "");
  config.mqttPort     = MQTT_DEFAULT_PORT;
  config.topicPassos  = prefs.getString("topic", DEFAULT_TOPIC);
  prefs.end();
}

void storageSalvarConfig(const ConfigRede_t& config) {
  prefs.begin(NVS_NAMESPACE, false);
  prefs.putString("ssid", config.wifiSsid);
  prefs.putString("pass", config.wifiPassword);
  prefs.putString("broker", config.mqttBroker);
  prefs.putString("topic", config.topicPassos);
  prefs.end();
}

bool storageProcessarLinhaSerial(String linha, ConfigRede_t& config) {
  linha.trim();
  if (!linha.startsWith("CFG:")) return false;

  String json = linha.substring(4);
  Serial.println("\n⚙️ [CONFIG] Nova configuração recebida do Site Web!");

  String novoSsid   = extrairCampoJson(json, "ssid");
  String novaPass   = extrairCampoJson(json, "pass");
  String novoBroker = extrairCampoJson(json, "broker");
  String novoTopic  = extrairCampoJson(json, "topic");

  if (novoSsid.length() > 0)   config.wifiSsid     = novoSsid;
  if (novaPass.length() > 0)   config.wifiPassword = novaPass;
  if (novoBroker.length() > 0) config.mqttBroker   = novoBroker;
  if (novoTopic.length() > 0)  config.topicPassos  = novoTopic;

  storageSalvarConfig(config);

  Serial.println("💾 [FLASH] Salvo com sucesso na memória interna do ESP32:");
  Serial.print("   - Wi-Fi SSID : "); Serial.println(config.wifiSsid);
  Serial.print("   - Broker MQTT: "); Serial.println(config.mqttBroker);
  Serial.print("   - Tópico     : "); Serial.println(config.topicPassos);
  return true;
}
