#ifndef DANCEPAD_TYPES_H
#define DANCEPAD_TYPES_H

#include <Arduino.h>

enum DirecaoSeta : uint8_t {
  SETA_UP    = 0,
  SETA_DOWN  = 1,
  SETA_LEFT  = 2,
  SETA_RIGHT = 3
};

struct EventoPasso_t {
  DirecaoSeta direcao;
  uint32_t    timestamp;
};

struct ConfigRede_t {
  String wifiSsid;
  String wifiPassword;
  String mqttBroker;
  int    mqttPort;
  String topicPassos;
};

inline const char* nomeDaSeta(DirecaoSeta dir) {
  static const char* const NOMES[] = { "UP", "DOWN", "LEFT", "RIGHT" };
  return (dir <= SETA_RIGHT) ? NOMES[dir] : "UNKNOWN";
}

#endif // DANCEPAD_TYPES_H
