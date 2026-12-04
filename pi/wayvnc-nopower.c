/*
 * Loaded into PiLink's wayvnc with LD_PRELOAD. Hides the compositor's output power management
 * protocol from wayvnc. On a Pi without a monitor (labwc's headless output), the output reports
 * "off" and cannot be switched on, so wayvnc would wait forever for it to power on and send only
 * a blank grey screen. Without the protocol, wayvnc starts capturing at once.
 *
 * Build: cc -shared -fPIC -O2 -o wayvnc-nopower.so wayvnc-nopower.c -ldl
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdint.h>
#include <string.h>

struct wl_proxy;

struct registry_listener {
    void (*global)(void *data, struct wl_proxy *registry, uint32_t name, const char *interface, uint32_t version);
    void (*global_remove)(void *data, struct wl_proxy *registry, uint32_t name);
};

#define SLOTS 16
static struct {
    struct wl_proxy *registry;
    const struct registry_listener *orig;
    struct registry_listener mine;
} slots[SLOTS];
static unsigned next_slot;

static const struct registry_listener *orig_for(struct wl_proxy *registry) {
    for (int i = 0; i < SLOTS; i++)
        if (slots[i].registry == registry) return slots[i].orig;
    return NULL;
}

static void on_global(void *data, struct wl_proxy *registry, uint32_t name, const char *interface, uint32_t version) {
    const struct registry_listener *l = orig_for(registry);
    if (strcmp(interface, "zwlr_output_power_manager_v1") == 0 || !l || !l->global) return;
    l->global(data, registry, name, interface, version);
}

static void on_global_remove(void *data, struct wl_proxy *registry, uint32_t name) {
    const struct registry_listener *l = orig_for(registry);
    if (l && l->global_remove) l->global_remove(data, registry, name);
}

int wl_proxy_add_listener(struct wl_proxy *proxy, void (**implementation)(void), void *data) {
    static int (*real)(struct wl_proxy *, void (**)(void), void *);
    static const char *(*get_class)(struct wl_proxy *);
    if (!real) {
        real = (int (*)(struct wl_proxy *, void (**)(void), void *))dlsym(RTLD_NEXT, "wl_proxy_add_listener");
        get_class = (const char *(*)(struct wl_proxy *))dlsym(RTLD_NEXT, "wl_proxy_get_class");
    }
    if (get_class && strcmp(get_class(proxy), "wl_registry") == 0) {
        unsigned i = next_slot++ % SLOTS;
        slots[i].registry = proxy;
        slots[i].orig = (const struct registry_listener *)implementation;
        slots[i].mine.global = on_global;
        slots[i].mine.global_remove = on_global_remove;
        return real(proxy, (void (**)(void))&slots[i].mine, data);
    }
    return real(proxy, implementation, data);
}
