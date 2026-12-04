#ifndef DANCEPAD_HARDWARE_H
#define DANCEPAD_HARDWARE_H

#include <Arduino.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include "types.h"

void hardwareInit();
void hardwareAtualizarLeds();
QueueHandle_t hardwareObterFilaPassos();

#endif // DANCEPAD_HARDWARE_H
