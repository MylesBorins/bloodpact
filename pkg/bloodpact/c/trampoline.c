#include <stdint.h>
#include <stddef.h>
#include <string.h>

extern uint64_t bloodpact_dispatch(uint64_t env, uint64_t info);

__attribute__((weak)) void bloodpact_async_i64_exec(uint64_t env, uint64_t data) {
    (void)env;
    (void)data;
}

__attribute__((weak)) void bloodpact_async_i64_complete(uint64_t env, int32_t status, uint64_t data) {
    (void)env;
    (void)status;
    (void)data;
}

uint64_t bloodpact_dispatch_ptr(void) {
    return (uint64_t)(uintptr_t)&bloodpact_dispatch;
}

uint64_t bloodpact_async_i64_exec_ptr(void) {
    return (uint64_t)(uintptr_t)&bloodpact_async_i64_exec;
}

uint64_t bloodpact_async_i64_complete_ptr(void) {
    return (uint64_t)(uintptr_t)&bloodpact_async_i64_complete;
}

void bloodpact_memcpy(uint8_t *dst, uint64_t src_addr, size_t len) {
    if (len > 0 && dst != NULL && src_addr != 0) {
        memcpy(dst, (const void *)(uintptr_t)src_addr, len);
    }
}
