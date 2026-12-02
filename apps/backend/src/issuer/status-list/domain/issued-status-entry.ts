/**
 * A status entry as a credential references it: the URI of its status list
 * and its index (the `status_list` claim of a Token Status List reference).
 */
export interface IssuedStatusEntry {
    uri: string;
    idx: number;
}
