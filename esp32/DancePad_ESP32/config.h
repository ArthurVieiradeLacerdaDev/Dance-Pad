#ifndef DANCEPAD_CONFIG_H
#define DANCEPAD_CONFIG_H

#include <Arduino.h>

// =================================================================
// Pinagem oficial do controlador de mesa (entradas em INPUT_PULLUP)
// =================================================================
constexpr uint8_t PIN_UP    = 15;  // D15 -> Seta Cima
constexpr uint8_t PIN_DOWN  = 18;  // D18 -> Seta Baixo
constexpr uint8_t PIN_LEFT  = 5;   // D5  -> Seta Esquerda
constexpr uint8_t PIN_RIGHT = 4;   // D4  -> Seta Direita

// =================================================================
// Pinagem oficial dos 4 LEDs arcade independentes (OUTPUT)
// =================================================================
constexpr uint8_t LED_UP    = 19;  // D19 -> LED Verde (Cima)
constexpr uint8_t LED_DOWN  = 22;  // D22 -> LED Vermelho (Baixo)
constexpr uint8_t LED_LEFT  = 23;  // D23 -> LED Azul (Esquerda)
constexpr uint8_t LED_RIGHT = 21;  // D21 -> LED Amarelo (Direita)

// =================================================================
// Parâmetros de Tempo Real e Comunicação
// =================================================================
constexpr uint32_t SERIAL_BAUD_RATE   = 115200;
constexpr uint32_t DEBOUNCE_MS        = 140;
constexpr uint8_t  FILA_PASSOS_TAM    = 16;
constexpr int      MQTT_DEFAULT_PORT  = 1883;
constexpr char     DEFAULT_TOPIC[]    = "str/ddr/passos";
constexpr char     STATUS_TOPIC[]     = "str/ddr/status";
constexpr char     NVS_NAMESPACE[]    = "dancepad";

#endif // DANCEPAD_CONFIG_H
