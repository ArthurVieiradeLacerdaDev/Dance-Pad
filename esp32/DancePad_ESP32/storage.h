#ifndef DANCEPAD_STORAGE_H
#define DANCEPAD_STORAGE_H

#include <Arduino.h>
#include "types.h"

void storageCarregarConfig(ConfigRede_t& config);
void storageSalvarConfig(const ConfigRede_t& config);
bool storageProcessarLinhaSerial(String linha, ConfigRede_t& config);

#endif // DANCEPAD_STORAGE_H
