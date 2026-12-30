#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>

extern uint64_t bloodpact_dispatch(uint64_t env, uint64_t info);

// Blood's embedding runtime.
extern int32_t blood_thread_enter(void);
extern int32_t blood_last_trap_code(void);
extern const char *blood_last_trap_msg(void);

extern int32_t napi_throw_error(uint64_t env, const char *code, const char *msg);
extern int32_t napi_create_async_work(uint64_t env, uint64_t resource, uint64_t name, void (*execute)(uint64_t, void *),
                                      void (*complete)(uint64_t, int32_t, void *), void *data, uint64_t *out);
extern int32_t napi_queue_async_work(uint64_t env, uint64_t work);
extern int32_t napi_delete_async_work(uint64_t env, uint64_t work);

__attribute__((weak)) void bloodpact_async_i64_exec(uint64_t env, uint64_t data) {
    (void)env;
    (void)data;
}

__attribute__((weak)) void bloodpact_async_i64_complete(uint64_t env, int32_t status, uint64_t data) {
    (void)env;
    (void)status;
    (void)data;
}

// A Blood trap makes an exported function return 0, which JS would see as `undefined`.
static uint64_t guarded_dispatch(uint64_t env, uint64_t info) {
    uint64_t out = bloodpact_dispatch(env, info);
    if (out == 0 && blood_last_trap_code() != 0) {
        napi_throw_error(env, "ERR_BLOOD_TRAP", blood_last_trap_msg());
    }
    return out;
}

uint64_t bloodpact_dispatch_ptr(void) {
    return (uint64_t)(uintptr_t)&guarded_dispatch;
}

static void i64_exec(uint64_t env, uint64_t data) {
    (void)blood_thread_enter();
    bloodpact_async_i64_exec(env, data);
}

uint64_t bloodpact_async_i64_exec_ptr(void) {
    return (uint64_t)(uintptr_t)&i64_exec;
}

uint64_t bloodpact_async_i64_complete_ptr(void) {
    return (uint64_t)(uintptr_t)&bloodpact_async_i64_complete;
}

// Async operations reuse `bloodpact_dispatch`, so addons need no extra entry points. Node never
// passes a null env or info: env 0 runs the job in `info` on a worker, info 0 settles its promise.
typedef struct {
    uint64_t job;
    uint64_t work;
    char trap[512];
} task;

static _Thread_local task *settling;

static void task_execute(uint64_t env, void *data) {
    task *t = data;
    (void)env;
    (void)blood_thread_enter();
    bloodpact_dispatch(0, t->job);
    if (blood_last_trap_code() != 0) {
        const char *msg = blood_last_trap_msg();
        strncpy(t->trap, msg != NULL && msg[0] != '\0' ? msg : "Blood code crashed", sizeof t->trap - 1);
    }
}

static void task_complete(uint64_t env, int32_t status, void *data) {
    task *t = data;
    (void)status;
    settling = t;
    guarded_dispatch(env, 0);
    settling = NULL;
    napi_delete_async_work(env, t->work);
    free(t);
}

int32_t bloodpact_task_queue(uint64_t env, uint64_t name, uint64_t job) {
    task *t = calloc(1, sizeof *t);
    if (t == NULL) return 9; // napi_generic_failure
    t->job = job;
    int32_t status = napi_create_async_work(env, 0, name, task_execute, task_complete, t, &t->work);
    if (status == 0) {
        status = napi_queue_async_work(env, t->work);
        if (status == 0) return 0;
        napi_delete_async_work(env, t->work);
    }
    free(t);
    return status;
}

uint64_t bloodpact_task_job(void) {
    return settling != NULL ? settling->job : 0;
}

uint64_t bloodpact_task_trap(uint8_t *out, size_t cap) {
    if (settling == NULL) return 0;
    size_t len = strlen(settling->trap);
    if (len > cap) len = cap;
    memcpy(out, settling->trap, len);
    return len;
}

void bloodpact_memcpy(uint8_t *dst, uint64_t src_addr, size_t len) {
    if (len > 0 && dst != NULL && src_addr != 0) {
        memcpy(dst, (const void *)(uintptr_t)src_addr, len);
    }
}
