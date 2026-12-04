#include "hardware.h"
#include "config.h"

static QueueHandle_t filaPassos = nullptr;
static volatile uint32_t ultimoClique[4] = { 0, 0, 0, 0 };

static void IRAM_ATTR isrGenerica(DirecaoSeta dir, uint8_t pino) {
  uint32_t agora = xTaskGetTickCountFromISR() * portTICK_PERIOD_MS;
  if (agora - ultimoClique[dir] > DEBOUNCE_MS) {
    if (digitalRead(pino) == LOW) {
      ultimoClique[dir] = agora;

      // Feedback luminoso determinístico imediato na ISR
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

static void IRAM_ATTR isrUp()    { isrGenerica(SETA_UP, PIN_UP); }
static void IRAM_ATTR isrDown()  { isrGenerica(SETA_DOWN, PIN_DOWN); }
static void IRAM_ATTR isrLeft()  { isrGenerica(SETA_LEFT, PIN_LEFT); }
static void IRAM_ATTR isrRight() { isrGenerica(SETA_RIGHT, PIN_RIGHT); }

void hardwareInit() {
  filaPassos = xQueueCreate(FILA_PASSOS_TAM, sizeof(EventoPasso_t));

  pinMode(PIN_UP, INPUT_PULLUP);
  pinMode(PIN_DOWN, INPUT_PULLUP);
  pinMode(PIN_LEFT, INPUT_PULLUP);
  pinMode(PIN_RIGHT, INPUT_PULLUP);

  pinMode(LED_UP, OUTPUT);    digitalWrite(LED_UP, LOW);
  pinMode(LED_DOWN, OUTPUT);  digitalWrite(LED_DOWN, LOW);
  pinMode(LED_LEFT, OUTPUT);  digitalWrite(LED_LEFT, LOW);
  pinMode(LED_RIGHT, OUTPUT); digitalWrite(LED_RIGHT, LOW);

  attachInterrupt(digitalPinToInterrupt(PIN_UP), isrUp, FALLING);
  attachInterrupt(digitalPinToInterrupt(PIN_DOWN), isrDown, FALLING);
  attachInterrupt(digitalPinToInterrupt(PIN_LEFT), isrLeft, FALLING);
  attachInterrupt(digitalPinToInterrupt(PIN_RIGHT), isrRight, FALLING);
}

void hardwareAtualizarLeds() {
  // Cada LED permanece aceso enquanto sua seta estiver pressionada (LOW)
  digitalWrite(LED_UP,    (digitalRead(PIN_UP)    == LOW) ? HIGH : LOW);
  digitalWrite(LED_DOWN,  (digitalRead(PIN_DOWN)  == LOW) ? HIGH : LOW);
  digitalWrite(LED_LEFT,  (digitalRead(PIN_LEFT)  == LOW) ? HIGH : LOW);
  digitalWrite(LED_RIGHT, (digitalRead(PIN_RIGHT) == LOW) ? HIGH : LOW);
}

QueueHandle_t hardwareObterFilaPassos() {
  return filaPassos;
}
