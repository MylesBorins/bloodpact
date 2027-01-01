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
extern int32_t napi_cancel_async_work(uint64_t env, uint64_t work);
extern int32_t napi_get_cb_info(uint64_t env, uint64_t info, size_t *argc, uint64_t *argv,
                                uint64_t *this_arg, void **data);
typedef uint64_t (*bp_listener_fn)(uint64_t env, uint64_t info);
extern int32_t napi_create_function(uint64_t env, const char *name, size_t length, bp_listener_fn fn,
                                    void *data, uint64_t *result);

#define BLOODPACT_ABORT_INFO (UINT64_MAX - 2)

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

// One record per async call with a signal. JavaScript can keep the abort listener after the call
// settles, so the listener holds an id and never a pointer. Every function here runs on the
// JavaScript thread of the record's environment, so the list is per thread and needs no lock.
typedef struct bp_abort {
    uint64_t id;
    uint64_t env;
    uint64_t box;
    uint64_t work;
    int aborted;
    struct bp_abort *next;
} bp_abort;

static _Thread_local bp_abort *bp_aborts;
static _Thread_local uint64_t bp_next_abort_id = 1;
static _Thread_local uint64_t bp_abort_current;

static bp_abort *bp_abort_find(uint64_t id) {
    bp_abort *a = bp_aborts;
    while (a != NULL && a->id != id) a = a->next;
    return a;
}

static uint64_t bp_abort_listener(uint64_t env, uint64_t info) {
    void *data = NULL;
    if (napi_get_cb_info(env, info, NULL, NULL, NULL, &data) != 0) {
        return 0;
    }
    bp_abort_current = (uint64_t)(uintptr_t)data;
    guarded_dispatch(env, BLOODPACT_ABORT_INFO);
    bp_abort_current = 0;
    return 0;
}

uint64_t bloodpact_abort_new(uint64_t env, uint64_t box) {
    bp_abort *a = calloc(1, sizeof *a);
    if (a == NULL) return 0;
    a->id = bp_next_abort_id++;
    a->env = env;
    a->box = box;
    a->next = bp_aborts;
    bp_aborts = a;
    return a->id;
}

int32_t bloodpact_abort_listener(uint64_t env, uint64_t id, uint64_t *out) {
    return napi_create_function(env, "abort", (size_t)-1, bp_abort_listener,
                                (void *)(uintptr_t)id, out);
}

// Returns the box to notify, or 0 when the call has already settled.
uint64_t bloodpact_abort_fire_current(void) {
    bp_abort *a = bp_abort_find(bp_abort_current);
    if (a == NULL || a->aborted) return 0;
    a->aborted = 1;
    if (a->work != 0) napi_cancel_async_work(a->env, a->work);
    return a->box;
}

int32_t bloodpact_abort_aborted(uint64_t id) {
    bp_abort *a = bp_abort_find(id);
    return a != NULL ? a->aborted : 0;
}

void bloodpact_abort_free(uint64_t id) {
    for (bp_abort **pp = &bp_aborts; *pp != NULL; pp = &(*pp)->next) {
        if ((*pp)->id == id) {
            bp_abort *a = *pp;
            *pp = a->next;
            free(a);
            return;
        }
    }
}

// Async functions reuse `bloodpact_dispatch`, so addons need no extra entry points. Node never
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

int32_t bloodpact_task_queue(uint64_t env, uint64_t name, uint64_t job, uint64_t abort) {
    task *t = calloc(1, sizeof *t);
    if (t == NULL) return 9; // napi_generic_failure
    t->job = job;
    int32_t status = napi_create_async_work(env, 0, name, task_execute, task_complete, t, &t->work);
    if (status == 0) {
        if (abort != 0) {
            bp_abort *a = bp_abort_find(abort);
            if (a != NULL) a->work = t->work;
        }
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
